// «В сети» (v8.6.0): отметка устройства не чаще раза в 2 минуты и только под своей
// сессией; чужие отметки — общий снимок для всех экранов, один запрос на всех.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpc = vi.fn()
const hasSession = vi.fn()
vi.mock('./supabase.js', () => ({ supabase: { rpc: (...a) => rpc(...a) }, hasSession: (...a) => hasSession(...a) }))
const { markPresenceTab, touchPresence, refreshPresence, getPresence, subscribePresence, resetPresence, TOUCH_EVERY_MS, FETCH_EVERY_MS } =
  await import('./presence.js')

beforeEach(() => {
  resetPresence()
  rpc.mockReset().mockResolvedValue({ data: null, error: null })
  hasSession.mockReset().mockResolvedValue(true)
  vi.stubGlobal('navigator', { onLine: true })
})

describe('touchPresence', () => {
  it('отмечается под своей сессией и не чаще раза в 2 минуты', async () => {
    await touchPresence('u1', 1_000_000)
    await touchPresence('u1', 1_000_000 + 30_000)
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('touch_my_presence')
    await touchPresence('u1', 1_000_000 + TOUCH_EVERY_MS)
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('офлайн, без сессии или без учетки — ничего; ошибки не наружу', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    await touchPresence('u1')
    vi.stubGlobal('navigator', { onLine: true })
    hasSession.mockResolvedValue(false)
    await touchPresence('u1')
    await touchPresence(null)
    expect(rpc).not.toHaveBeenCalled()
    hasSession.mockRejectedValue(new Error('boom'))
    await expect(touchPresence('u1')).resolves.toBeUndefined()
    hasSession.mockResolvedValue(true)
    rpc.mockRejectedValue(new Error('net'))
    await expect(touchPresence('u1', 9_000_000)).resolves.toBeUndefined()
  })
})

describe('refreshPresence', () => {
  it('общий снимок: Map(user → отметка), подписчики узнают', async () => {
    rpc.mockResolvedValue({ data: [{ user_id: 'a', last_seen_at: 't1' }, { user_id: 'b', last_seen_at: 't2' }], error: null })
    const seen = vi.fn()
    const off = subscribePresence(seen)
    await refreshPresence('me', { now: 1 })
    expect(rpc).toHaveBeenCalledWith('presence_visible_now')
    expect(getPresence().get('a')).toBe('t1')
    expect(seen).toHaveBeenCalledTimes(1)
    off()
  })

  it('раз в четыре секунды; параллельные вызовы — один запрос', async () => {
    rpc.mockResolvedValue({ data: [], error: null })
    await Promise.all([refreshPresence('me', { now: 1 }), refreshPresence('me', { now: 1 })])
    expect(rpc).toHaveBeenCalledTimes(1)
    await refreshPresence('me', { now: 1 + 1000 })
    expect(rpc).toHaveBeenCalledTimes(1)
    await refreshPresence('me', { now: 1 + FETCH_EVERY_MS })
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('нет функции на сервере — снимок прежний, без ошибки', async () => {
    rpc.mockResolvedValue({ data: [{ user_id: 'a', last_seen_at: 't1' }], error: null })
    await refreshPresence('me', { now: 1 })
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202' } })
    await refreshPresence('me', { force: true, now: 2 })
    expect(getPresence().get('a')).toBe('t1')
  })

  it('выход из учетки — снимок пуст', async () => {
    rpc.mockResolvedValue({ data: [{ user_id: 'a', last_seen_at: 't1' }], error: null })
    await refreshPresence('me', { now: 1 })
    resetPresence()
    expect(getPresence().size).toBe(0)
  })
})

it('передает состояние конкретной вкладки только для своей сессии', async () => {
  await markPresenceTab('u1', 'tab', 2, false)
  expect(rpc).toHaveBeenCalledWith('set_presence_tab', {
    p_user: 'u1', p_tab: 'tab', p_revision: 2, p_visible: false,
  })
  hasSession.mockResolvedValue(false)
  await markPresenceTab('u1', 'tab', 3, true)
  vi.stubGlobal('navigator', { onLine: false })
  await markPresenceTab('u1', 'tab', 4, true)
  expect(rpc).toHaveBeenCalledTimes(1)
})

it('истекшая отметка гаснет даже при обрыве сети наблюдателя', async () => {
  rpc.mockResolvedValue({ data: [{ user_id: 'a', last_seen_at: 't', online_ms: 400 }], error: null })
  await refreshPresence('me', { now: 100 })
  expect(getPresence().get('a')).toEqual({ lastSeen: 't', onlineUntil: 500 })
  vi.stubGlobal('navigator', { onLine: false })
  await refreshPresence('me', { now: 501 })
  expect(getPresence().get('a').onlineUntil).toBe(0)
})

it('до обновления сервера читает и отправляет прежние отметки', async () => {
  rpc.mockResolvedValueOnce({ error: { code: 'PGRST202' } }).mockResolvedValue({ data: [] })
  await refreshPresence('me')
  expect(rpc).toHaveBeenLastCalledWith('presence_visible')
  await markPresenceTab('me', 'tab', 1, true)
  expect(rpc).toHaveBeenLastCalledWith('touch_my_presence')
  resetPresence()
  rpc.mockResolvedValueOnce({ error: { code: 'PGRST202' } })
  await markPresenceTab('me', 'tab', 2, false)
  expect(rpc).toHaveBeenLastCalledWith('set_presence_tab', expect.any(Object))
})
