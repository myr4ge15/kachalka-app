// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { supabase, hasSession } from './supabase.js'
import { checkDomainMigration, inspectDomainMigration } from './domainMigration.js'
import { pagesRoute, PAGES_URL, reportMigrationCheck, touchDomainMigration, fetchDomainMigrationStatus, prepareDomainMigration } from './domainMigrationStatus.js'

vi.mock('./supabase.js', () => ({ supabase: { rpc: vi.fn() }, hasSession: vi.fn() }))
vi.mock('./domainMigration.js', () => ({ checkDomainMigration: vi.fn(), inspectDomainMigration: vi.fn() }))
vi.mock('./local.js', () => ({ db: { name: 'gym_app_u' } }))
const build = vi.hoisted(() => ({ APP_VERSION: '1.10.0', IS_BETA: false }))
vi.mock('../lib/appVersion.js', () => build)
beforeEach(() => {
  vi.resetAllMocks()
  build.IS_BETA = false
  localStorage.clear()
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  vi.stubGlobal('window', { location: { protocol: 'https:', hostname: 'myr4ge15.github.io', pathname: '/kachalka-app/' } })
  hasSession.mockResolvedValue(true)
  supabase.rpc.mockResolvedValue({ data: [], error: null })
  checkDomainMigration.mockResolvedValue('ready')
  inspectDomainMigration.mockResolvedValue('ready')
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('передает контракт RPC, стабильный id браузера и проверяет свою сессию', async () => {
  await reportMigrationCheck('u', 'ready')
  const args = supabase.rpc.mock.calls[0][1]
  expect(args).toMatchObject({ p_domain: 'old', p_version: '1.10.0', p_save_state: 'ready', p_device_label: 'Браузер' })
  expect(args.p_device_id).toMatch(/^[0-9a-f-]{36}$/)
  await reportMigrationCheck('u', 'draft')
  expect(supabase.rpc.mock.calls[1][1].p_device_id).toBe(args.p_device_id)
  expect(hasSession).toHaveBeenCalledWith('u')
})
it('при возвращении сначала снимает старое подтверждение, затем проверяет данные', async () => {
  await touchDomainMigration('u')
  expect(checkDomainMigration).toHaveBeenCalledWith('u')
  expect(supabase.rpc.mock.calls.map((c) => c[1].p_save_state)).toEqual(['unknown', 'ready'])
})

it('переход ждет подтверждения сервера; heartbeat не может затереть его во время отправки', async () => {
  let finish
  supabase.rpc.mockReturnValue(new Promise((resolve) => { finish = resolve }))
  let settled = false
  const preparing = prepareDomainMigration('u').then((result) => { settled = true; return result })
  await vi.waitFor(() => expect(supabase.rpc).toHaveBeenCalledOnce())
  await touchDomainMigration('u')
  expect(supabase.rpc).toHaveBeenCalledOnce()
  expect(settled).toBe(false)
  finish({ error: null })
  expect(await preparing).toBe('ready')
  expect(inspectDomainMigration).toHaveBeenCalledWith('u', expect.objectContaining({ name: 'gym_app_u' }))
})
it('переход дожидается фоновой проверки, чтобы ее результат не затер подтверждение', async () => {
  let finish
  checkDomainMigration.mockReturnValueOnce(new Promise((resolve) => { finish = resolve })).mockResolvedValue('ready')
  const heartbeat = touchDomainMigration('u')
  await vi.waitFor(() => expect(checkDomainMigration).toHaveBeenCalledOnce())
  const preparing = prepareDomainMigration('u')
  expect(await prepareDomainMigration('u')).toBe('sync')
  finish('sync')
  await heartbeat
  expect(await preparing).toBe('ready')
  expect(supabase.rpc.mock.calls.map((c) => c[1].p_save_state)).toEqual(['unknown', 'sync', 'ready'])
})
it('ошибка записи ready дает повторяемую ошибку вместо немедленного перехода', async () => {
  supabase.rpc.mockResolvedValue({ error: { code: '500' } })
  expect(await prepareDomainMigration('u')).toBe('report')
  supabase.rpc.mockResolvedValue({ error: null })
  expect(await prepareDomainMigration('u')).toBe('ready')
})
it.each(['draft', 'pending', 'account', 'offline'])('изменения во время отправки (%s) блокируют переход и исправляют отметку', async (state) => {
  inspectDomainMigration.mockResolvedValue(state)
  expect(await prepareDomainMigration('u')).toBe(state)
  expect(supabase.rpc.mock.lastCall[1].p_save_state).toBe(state)
})
it('провал первоначальной проверки не отправляет ready', async () => {
  checkDomainMigration.mockResolvedValue('pending')
  expect(await prepareDomainMigration('u')).toBe('pending')
  expect(supabase.rpc.mock.lastCall[1].p_save_state).toBe('pending')
  expect(inspectDomainMigration).not.toHaveBeenCalled()
})
it.each(['draft', 'pending', 'sync', 'offline'])('передает неуспешный результат %s', async (state) => {
  checkDomainMigration.mockResolvedValue(state)
  await touchDomainMigration('u')
  expect(supabase.rpc.mock.lastCall[1].p_save_state).toBe(state)
})
it('ошибка чтения не становится подтверждением; смена учетки оставляет unknown', async () => {
  checkDomainMigration.mockRejectedValue(new Error('read'))
  await touchDomainMigration('u')
  expect(supabase.rpc.mock.lastCall[1].p_save_state).toBe('error')
  checkDomainMigration.mockResolvedValue('account')
  await touchDomainMigration('u')
  expect(supabase.rpc.mock.lastCall[1].p_save_state).toBe('unknown')
})
it('новый домен отмечает активность без проверки старой базы', async () => {
  window.location.hostname = 'kachalka-app.ru'
  window.location.pathname = '/app/'
  await touchDomainMigration('u')
  expect(supabase.rpc.mock.lastCall[1]).toMatchObject({ p_domain: 'new', p_save_state: 'unknown' })
  expect(checkDomainMigration).not.toHaveBeenCalled()
})
it('офлайн, чужая сессия, неизвестный адрес и отсутствие учетки не создают отметок', async () => {
  await touchDomainMigration(null)
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  await touchDomainMigration('u')
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  hasSession.mockResolvedValue(false)
  await touchDomainMigration('u')
  window.location.hostname = 'localhost'
  await touchDomainMigration('u')
  expect(supabase.rpc).not.toHaveBeenCalled()
  expect(checkDomainMigration).not.toHaveBeenCalled()
})
it('два heartbeat не запускают две проверки', async () => {
  let finish
  checkDomainMigration.mockReturnValue(new Promise((r) => { finish = r }))
  const first = touchDomainMigration('u')
  await vi.waitFor(() => expect(checkDomainMigration).toHaveBeenCalledOnce())
  await touchDomainMigration('u')
  finish('ready')
  await first
  expect(checkDomainMigration).toHaveBeenCalledOnce()
})
it('сбой сети или localStorage не ломает приложение и не посылает ложное ready', async () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('storage') })
  await expect(touchDomainMigration('u')).resolves.toBeUndefined()
  expect(supabase.rpc).not.toHaveBeenCalled()
  vi.restoreAllMocks()
  supabase.rpc.mockRejectedValue(new Error('network'))
  await expect(touchDomainMigration('u')).resolves.toBeUndefined()
})
it('админская витрина: данные и явные ошибки офлайна, сессии, SQL, 2FA и сети', async () => {
  const rows = [{ user_id: 'u', name: 'Саня', devices: [] }]
  supabase.rpc.mockResolvedValue({ data: rows })
  expect(await fetchDomainMigrationStatus('u')).toEqual(rows)
  expect(supabase.rpc).toHaveBeenCalledWith('admin_domain_migration_status')
  for (const [code, message] of [['42883', 'накат SQL'], ['PGRST202', 'накат SQL'], ['42501', '2FA'], ['500', 'Не удалось']]) {
    supabase.rpc.mockResolvedValue({ error: { code } })
    await expect(fetchDomainMigrationStatus('u')).rejects.toThrow(message)
  }
  supabase.rpc.mockResolvedValue({ data: null })
  await expect(fetchDomainMigrationStatus('u')).rejects.toThrow('прочитать')
  hasSession.mockResolvedValue(false)
  await expect(fetchDomainMigrationStatus('u')).rejects.toThrow('Сессия')
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  await expect(fetchDomainMigrationStatus('u')).rejects.toThrow('Нет сети')
})
it.each([['iPhone', 0, 'iPhone'], ['iPad', 0, 'iPad'], ['Macintosh', 5, 'iPad'], ['Android', 0, 'Android']])('краткая подпись устройства %s', async (ua, touches, label) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua)
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: touches })
  await reportMigrationCheck('u', 'bad-state')
  expect(supabase.rpc.mock.lastCall[1]).toMatchObject({ p_device_label: label, p_save_state: 'unknown' })
})

function primary(managed = false) {
  Object.assign(window.location, { hostname: 'kachalka-app.ru', pathname: '/app/' })
  supabase.rpc.mockResolvedValue({ data: managed, error: null })
  const request = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ version: '1.10.0', epoch: 3 }) })
  vi.stubGlobal('fetch', request)
  return request
}

it('управляемый переход проверяет резерв и подтверждает решение для этой учетки', async () => {
  const request = primary(true)
  expect(await pagesRoute('u')).toBe('managed')
  expect(request).toHaveBeenCalledWith(PAGES_URL + 'version.json', expect.objectContaining({ cache: 'no-store', credentials: 'omit' }))
  expect(supabase.rpc).toHaveBeenCalledWith('domain_route')
  const progress = vi.fn()
  expect(await prepareDomainMigration('u', 'managed', progress)).toBe('ready')
  expect(progress.mock.calls.flat()).toEqual(['confirm', 'inspect'])
  expect(supabase.rpc).toHaveBeenLastCalledWith('confirm_pages_migration', expect.objectContaining({ p_user_id: 'u', p_managed: true }))
  expect(request).toHaveBeenCalledTimes(2)
  inspectDomainMigration.mockResolvedValue('draft')
  expect(await prepareDomainMigration('u', 'managed')).toBe('draft')
})
it('не уходит при отмене флага или устаревшей копии', async () => {
  const request = primary(true)
  request.mockResolvedValueOnce({ ok: true, json: async () => ({ epoch: 3, version: '1.9.0' }) })
  expect(await pagesRoute('u')).toBeNull()
  request.mockResolvedValueOnce({ ok: false })
  expect(await prepareDomainMigration('u', 'managed')).toBe('report')
  supabase.rpc.mockResolvedValue({ data: false })
  expect(await prepareDomainMigration('u', 'managed')).toBe('report')
})
it('нет перехода с Pages, без сессии, офлайн, при ошибках RPC и недоступности резерва', async () => {
  expect(await pagesRoute('u')).toBeNull()
  const request = primary(true)
  hasSession.mockResolvedValueOnce(false)
  expect(await pagesRoute('u')).toBeNull()
  supabase.rpc.mockResolvedValueOnce({ error: {} }).mockRejectedValueOnce(new Error())
  expect(await pagesRoute('u')).toBeNull()
  expect(await pagesRoute('u')).toBeNull()
  request.mockRejectedValueOnce(new Error())
  expect(await pagesRoute('u')).toBeNull()
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  expect(await pagesRoute('u')).toBeNull()
  expect(request).toHaveBeenCalledOnce()
})
it('при сбое повторяет запрос и отменяет переход, если основной адрес ожил', async () => {
  vi.useFakeTimers()
  try {
    const request = primary()
    expect(await pagesRoute('u')).toBeNull()
    request.mockRejectedValueOnce(new Error())
    const transient = pagesRoute('u')
    await vi.advanceTimersByTimeAsync(3001)
    expect(await transient).toBeNull()
    request.mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: false })
    const outage = pagesRoute('u')
    await vi.advanceTimersByTimeAsync(3001)
    expect(await outage).toBe('emergency')
    expect(await prepareDomainMigration('u', 'emergency')).toBe('report')
    request.mockResolvedValueOnce({ ok: false })
    supabase.rpc.mockResolvedValue({ data: true })
    expect(await prepareDomainMigration('u', 'emergency')).toBe('ready')
    expect(supabase.rpc.mock.lastCall[1].p_managed).toBe(false)
  } finally { vi.useRealTimers() }
})
it('на бете только явная проверка обращается к резерву, без запроса к основному домену', async () => {
  build.IS_BETA = true
  const request = primary()
  window.location.hostname = 'kachalka-beta.pages.dev'
  expect(await pagesRoute('u')).toBeNull()
  window.location.search = '?check-pages=1'
  const progress = vi.fn()
  expect(await pagesRoute('u', progress)).toBe('emergency')
  expect(progress.mock.calls.flat()).toEqual(['route', 'pages'])
  expect(request).toHaveBeenCalledOnce()
  expect(request.mock.calls[0][0]).toBe(PAGES_URL + 'version.json')
})
