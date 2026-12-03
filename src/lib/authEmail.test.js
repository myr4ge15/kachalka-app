import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { finishEmailLogin, sendEmailCode, verifyEmailCode } from './auth.js'

const api = vi.hoisted(() => ({
  signInWithOtp: vi.fn(), verifyOtp: vi.fn(), refreshSession: vi.fn(),
  getSession: vi.fn(), serverIdentity: vi.fn(), profile: vi.fn(),
}))
vi.mock('../db/supabase.js', () => ({
  supabase: { auth: api, from: () => ({ select: () => ({ eq: () => ({ single: api.profile }) }) }) },
  sessionAppUserId: (session) => session?.user?.app_metadata?.app_user_id,
  serverIdentity: api.serverIdentity,
}))

const email = 'member@example.test'
const pending = { access_token: 'pending', refresh_token: 'refresh', user: { id: 'auth-id' } }
const ready = { ...pending, access_token: 'ready', user: { id: 'auth-id', app_metadata: { app_user_id: 'profile-id' } } }
const profile = { id: 'profile-id', name: 'Женя', role: 'member' }
const response = (body, status = 200) => new Response(JSON.stringify(body), { status })

beforeEach(() => {
  vi.resetAllMocks()
  api.signInWithOtp.mockResolvedValue({ error: null })
  api.verifyOtp.mockResolvedValue({ data: { session: pending } })
  api.getSession.mockResolvedValue({ data: { session: ready } })
    .mockResolvedValueOnce({ data: { session: pending } })
  api.refreshSession.mockResolvedValue({ data: { session: ready } })
  api.profile.mockResolvedValue({ data: profile })
  api.serverIdentity.mockResolvedValue({ known: true, id: profile.id })
  vi.stubGlobal('fetch', vi.fn().mockImplementation(() => response({
    status: 'ready', profile_id: profile.id, refresh_required: true,
  })))
})

afterEach(() => vi.unstubAllGlobals())

it('вход по почте запрещает создание Auth-учетки, регистрация его разрешает', async () => {
  api.signInWithOtp.mockResolvedValueOnce({ error: { code: 'otp_disabled', status: 422 } })
  await sendEmailCode(email, false)
  await sendEmailCode(email, true)
  expect(api.signInWithOtp.mock.calls).toEqual([
    [{ email, options: { shouldCreateUser: false } }],
    [{ email, options: { shouldCreateUser: true } }],
  ])
})

it('проверяет восьмизначный код как строку, сохраняя ведущий ноль', async () => {
  await verifyEmailCode(email, '01234567')
  expect(api.verifyOtp).toHaveBeenCalledWith({ email, token: '01234567', type: 'email' })
  api.verifyOtp.mockResolvedValueOnce({ error: { status: 403 } })
  await expect(verifyEmailCode(email, '01234567')).rejects.toMatchObject({ code: 'invalid' })
})

it('завершает вход с обновлением токена и сверкой ID перед чтением профиля', async () => {
  await expect(finishEmailLogin('auth-id', 'Женя')).resolves.toEqual({ ...profile, emailLogin: true })
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/auth-email-profile'), expect.objectContaining({
    headers: expect.objectContaining({ authorization: 'Bearer pending' }),
    body: '{"name":"Женя"}',
  }))
  expect(api.refreshSession).toHaveBeenCalledWith()
  expect(api.refreshSession.mock.invocationCallOrder[0]).toBeLessThan(api.serverIdentity.mock.invocationCallOrder[0])
  expect(api.serverIdentity.mock.invocationCallOrder[0]).toBeLessThan(api.profile.mock.invocationCallOrder[0])
})

it('отличает незавершенный профиль от закрытой регистрации', async () => {
  fetch.mockImplementationOnce(() => response({ status: 'needs_name' }))
  await expect(finishEmailLogin('auth-id')).resolves.toBeNull()
  fetch.mockImplementationOnce(() => response({ error: 'profile_unavailable' }, 403))
  await expect(finishEmailLogin('auth-id', 'Женя')).rejects.toMatchObject({ code: 'closed' })
  expect(api.refreshSession).not.toHaveBeenCalled()
})

it.each([
  [{ known: false, id: null }, 'network'],
  [{ known: true, id: null }, 'session'],
  [{ known: true, id: 'other' }, 'session'],
])('не открывает профиль, если сервер вернул %j', async (identity, code) => {
  api.serverIdentity.mockResolvedValue(identity)
  await expect(finishEmailLogin('auth-id')).rejects.toMatchObject({ code })
  expect(api.profile).not.toHaveBeenCalled()
})

it('не принимает сессию, если пользователь сменился во время чтения профиля', async () => {
  api.getSession.mockReset().mockResolvedValueOnce({ data: { session: pending } })
    .mockResolvedValueOnce({ data: { session: { ...ready, user: { ...ready.user, id: 'other' } } } })
  await expect(finishEmailLogin('auth-id')).rejects.toMatchObject({ code: 'session' })
})

it('не продолжает подтверждение с чужой сессией после перезагрузки', async () => {
  await expect(finishEmailLogin('other')).rejects.toMatchObject({ code: 'session' })
  expect(fetch).not.toHaveBeenCalled()
})
