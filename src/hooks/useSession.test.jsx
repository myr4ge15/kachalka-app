// @vitest-environment jsdom
// Сессия приложения (v6.14.1, вынесена из App.jsx): восстановление, вход, выход,
// SIGNED_OUT. Главное — порядок: персональная база открыта ДО setUser, а при выходе
// экраны снимаются (user=null) ДО закрытия базы.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'

const order = []
const grants = vi.hoisted(() => new Map())
const gate = vi.hoisted(() => ({ promise: Promise.resolve() }))
let authListener = null
const restoredAuth = vi.hoisted(() => vi.fn())
vi.mock('../db/supabase.js', () => ({
  serverIdentity: vi.fn(async () => ({ known: true, id: 'u1' })),
  supabase: { auth: { getSession: restoredAuth, onAuthStateChange: (cb) => { authListener = cb; return { data: { subscription: { unsubscribe: vi.fn() } } } } } },
}))
vi.mock('../lib/auth.js', () => ({
  logout: vi.fn(async (before) => { await before?.(); await gate.promise; order.push('authLogout') }),
  getCachedProfile: vi.fn(async () => ({ id: 'u1', name: 'Дима', role: 'member' })),
}))
vi.mock('../db/push.js', () => ({
  releasePushOnLogout: vi.fn(async () => { order.push('releasePush') }),
  reconcilePushOwner: vi.fn(),
}))
vi.mock('../db/repo.js', () => ({
  getCachedUser: vi.fn(async () => ({ id: 'u1', name: 'Дима' })),
  setCachedName: vi.fn(async (id, name) => { order.push(`cache:${id}:${name}`) }),
}))
vi.mock('../db/local.js', () => ({
  loginDb: { meta: { get: async key => grants.get(key), put: async row => grants.set(row.key, row), delete: async key => grants.delete(key) } },
  openUserDb: vi.fn(async (id) => { order.push(`open:${id}`) }),
  closeUserDb: vi.fn(() => { order.push('close') }),
}))
vi.mock('../lib/splash.js', () => ({ markAppReady: vi.fn(() => order.push('ready')) }))

import { useSession, SESSION_KEY } from './useSession.js'
import { reconcilePushOwner } from '../db/push.js'
import { serverIdentity } from '../db/supabase.js'
import { openUserDb } from '../db/local.js'

// Записываем в order момент, когда хук отдал user (после рендера).
function track() {
  return renderHook(() => {
    const s = useSession(() => order.push('onLoggedIn'))
    return s
  })
}

beforeEach(() => { order.length = 0; authListener = null; gate.promise = Promise.resolve(); localStorage.clear(); grants.clear() })
afterEach(() => vi.clearAllMocks())

describe('useSession', () => {
  beforeEach(() => restoredAuth.mockResolvedValue({ data: { session: { user: { app_metadata: { app_user_id: 'u1' } } } } }))

  it.each([
    [false, 'u1', null],
    [true, 'u2', null],
    [true, null, null],
    [true, 'u1', { known: false, id: null }],
    [true, 'u1', { known: true, id: 'u2' }],
  ])('PIN-профиль закрыт без подтверждения владельца (%s, %s, %j)', async (online, owner, identity) => {
    const network = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
    try {
      restoredAuth.mockResolvedValue({ data: { session: { user: { app_metadata: { app_user_id: owner } } } } })
      if (identity) vi.mocked(serverIdentity).mockResolvedValueOnce(identity)
      localStorage.setItem(SESSION_KEY, JSON.stringify({ id: 'u1' }))
      const { result } = track()
      await waitFor(() => expect(order).toContain('ready'))
      expect(result.current.user).toBeNull()
      expect(openUserDb).not.toHaveBeenCalled()
    } finally { network.mockRestore() }
  })

  it.each([
    [false, null, 'u1'],
    [true, { known: false, unavailable: true }, 'u1'],
    [true, { known: true, id: null }, null],
    [true, { known: false, denied: true }, null],
  ])('после PIN учитывает доступность сети и отзыв сессии (%s, %j)', async (online, identity, expected) => {
    const first = track()
    await act(() => first.result.current.handleLogin({ id: 'u1', name: 'Дима' }))
    first.unmount()
    order.length = 0
    const network = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
    try {
      if (identity) vi.mocked(serverIdentity).mockResolvedValueOnce(identity)
      const { result } = track()
      await waitFor(() => expect(order).toContain('ready'))
      expect(result.current.user?.id ?? null).toBe(expected)
      if (!online) expect(restoredAuth).not.toHaveBeenCalled()
      if (identity?.known || identity?.denied) expect(localStorage.getItem(SESSION_KEY)).toBeNull()
    } finally { network.mockRestore() }
  })

  it('смена ID или выход делают сохраненный токен непригодным для офлайн-входа', async () => {
    const network = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    try {
      const first = track()
      await act(() => first.result.current.handleLogin({ id: 'u1', name: 'Дима' }))
      const stored = localStorage.getItem(SESSION_KEY)
      localStorage.setItem(SESSION_KEY, JSON.stringify({ ...JSON.parse(stored), id: 'u2' }))
      order.length = 0
      const second = track()
      await waitFor(() => expect(order).toContain('ready'))
      expect(second.result.current.user).toBeNull()
      second.unmount()
      await act(() => first.result.current.handleLogout())
      first.unmount()
      localStorage.setItem(SESSION_KEY, stored)
      order.length = 0
      const third = track()
      await waitFor(() => expect(order).toContain('ready'))
      expect(third.result.current.user).toBeNull()
    } finally { network.mockRestore() }
  })

  it('смена профиля во время подтверждения отменяет открытие прежней базы', async () => {
    let confirm
    vi.mocked(serverIdentity).mockImplementationOnce(() => new Promise((resolve) => { confirm = resolve }))
    const oldValue = JSON.stringify({ id: 'u1' })
    const newValue = JSON.stringify({ id: 'u2' })
    localStorage.setItem(SESSION_KEY, oldValue)
    const { result } = track()
    await waitFor(() => expect(confirm).toBeTypeOf('function'))
    localStorage.setItem(SESSION_KEY, newValue)
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: SESSION_KEY, oldValue, newValue }))
      confirm({ known: true, id: 'u1' })
    })
    expect(result.current.user).toBeNull()
    expect(order).toContain('close')
    expect(openUserDb).not.toHaveBeenCalled()
  })

  it('после смены онлайн-учетки в другой вкладке не открывает чужую локальную базу', async () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ id: 'old', emailLogin: true }))
    const { result } = track()
    await waitFor(() => expect(order).toContain('ready'))
    expect(result.current.user).toBeNull()
    expect(openUserDb).not.toHaveBeenCalled()
    expect(JSON.parse(localStorage.getItem(SESSION_KEY)).id).toBe('old')
  })

  it('выход в соседней вкладке закрывает журнал и базу в открытой вкладке', async () => {
    const { result } = track()
    await act(() => result.current.handleLogin({ id: 'u1', name: 'Дима', emailLogin: true }))
    const oldValue = localStorage.getItem(SESSION_KEY)
    localStorage.removeItem(SESSION_KEY)
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: SESSION_KEY, oldValue, newValue: null })))
    expect(result.current.user).toBeNull()
    expect(order).toContain('close')
  })

  it('открытый почтовый журнал восстанавливается в офлайне по своей сохраненной сессии', async () => {
    const network = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify({ id: 'u1', emailLogin: true }))
      const { result } = track()
      await waitFor(() => expect(result.current.user?.id).toBe('u1'))
      expect(serverIdentity).not.toHaveBeenCalled()
    } finally { network.mockRestore() }
  })
  it('без сохраненной сессии — сразу «готово», user = null', async () => {
    const { result } = track()
    await waitFor(() => expect(order).toEqual(['ready']))
    expect(result.current.user).toBeNull()
  })

  it('восстановление: база открыта ДО user, старый формат получает токен без имени и роли', async () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ id: 'u1', name: 'утекшее', role: 'admin' }))
    const { result } = track()
    await waitFor(() => expect(result.current.user).toMatchObject({ id: 'u1', name: 'Дима' }))
    expect(order).toEqual(['open:u1', 'ready'])
    expect(JSON.parse(localStorage.getItem(SESSION_KEY))).toEqual({ id: 'u1', offlineToken: expect.any(String) })
    expect(reconcilePushOwner).toHaveBeenCalledWith('u1')
  })

  it('вход: база → хранилище → user → onLoggedIn', async () => {
    const { result } = track()
    await act(() => result.current.handleLogin({ id: 'u2', name: 'Саня', role: 'admin' }))
    expect(order).toEqual(['ready', 'open:u2', 'onLoggedIn'])
    expect(result.current.user).toMatchObject({ id: 'u2' })
    expect(JSON.parse(localStorage.getItem(SESSION_KEY))).toEqual({ id: 'u2', offlineToken: expect.any(String) })
  })

  it('почтовый профиль сохраняет способ входа и восстанавливается без PIN', async () => {
    const first = track()
    await act(() => first.result.current.handleLogin({ id: 'u1', name: 'Дима', role: 'member', emailLogin: true }))
    expect(order).toEqual(['ready', 'cache:u1:Дима', 'open:u1', 'onLoggedIn'])
    expect(JSON.parse(localStorage.getItem(SESSION_KEY))).toEqual({ id: 'u1', emailLogin: true })
    first.unmount()
    const { result } = track()
    await waitFor(() => expect(result.current.user).toEqual({ id: 'u1', name: 'Дима', role: 'member', emailLogin: true }))
  })

  it('выход: user=null и база закрыта сразу, пуш и signOut — в фоне; второй вызов — тот же промис', async () => {
    const { result } = track()
    await act(() => result.current.handleLogin({ id: 'u2', name: 'Саня' }))
    order.length = 0
    let p1, p2
    await act(async () => { p1 = result.current.handleLogout(); p2 = result.current.handleLogout(); await p1 })
    expect(p1).toBe(p2)
    expect(order).toEqual(expect.arrayContaining(['releasePush', 'close', 'authLogout']))
    expect(order.indexOf('releasePush')).toBeLessThan(order.indexOf('authLogout'))
    expect(result.current.user).toBeNull()
    expect(localStorage.getItem(SESSION_KEY)).toBeNull()
  })

  it('экран входа не ждет сеть: пока выход идет в фоне, user уже null', async () => {
    const { result } = track()
    await act(() => result.current.handleLogin({ id: 'u2', name: 'Саня' }))
    let release
    gate.promise = new Promise((r) => { release = r })
    let done = false
    act(() => { result.current.handleLogout().then(() => { done = true }) })
    expect(result.current.user).toBeNull()
    expect(order).toContain('close')
    expect(localStorage.getItem(SESSION_KEY)).toBeNull()
    expect(done).toBe(false)
    await act(async () => { release(); await gate.promise })
    await waitFor(() => expect(done).toBe(true))
  })

  it('SIGNED_OUT своего фонового выхода не трогает уже вошедшего следующего', async () => {
    const { result } = track()
    await act(() => result.current.handleLogin({ id: 'u1', name: 'Дима' }))
    let release
    gate.promise = new Promise((r) => { release = r })
    act(() => { result.current.handleLogout() })
    await act(() => result.current.handleLogin({ id: 'u2', name: 'Аня' }))
    act(() => authListener('SIGNED_OUT'))
    expect(result.current.user?.id).toBe('u2')
    await act(async () => { release(); await gate.promise })
  })

  it('SIGNED_OUT от Supabase — на экран входа, база закрыта', async () => {
    const { result } = track()
    await act(() => result.current.handleLogin({ id: 'u2', name: 'Саня' }))
    act(() => authListener('SIGNED_OUT'))
    expect(result.current.user).toBeNull()
    expect(order.at(-1)).toBe('close')
  })

  it('SIGNED_IN: подписка на пуши еще раз сверяется — за вошедшей учеткой; до входа — нет', async () => {
    const { result } = track()
    await waitFor(() => expect(order).toEqual(['ready']))
    act(() => authListener('SIGNED_IN'))
    expect(reconcilePushOwner).not.toHaveBeenCalled()
    await act(() => result.current.handleLogin({ id: 'u2', name: 'Саня' }))
    vi.mocked(reconcilePushOwner).mockClear()
    act(() => authListener('SIGNED_IN'))
    expect(reconcilePushOwner).toHaveBeenCalledWith('u2')
    act(() => authListener('TOKEN_REFRESHED'))
    expect(reconcilePushOwner).toHaveBeenCalledOnce()
  })

  it('персональная база не открылась — экран входа, след в консоли, сплэш все равно снят', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(openUserDb).mockRejectedValueOnce(new Error('IDB blocked'))
    localStorage.setItem(SESSION_KEY, JSON.stringify({ id: 'u1' }))
    const { result } = track()
    await waitFor(() => expect(order).toContain('ready'))
    expect(result.current.user).toBeNull()
    expect(err).toHaveBeenCalledWith('Не удалось восстановить сессию:', expect.any(Error))
    err.mockRestore()
  })

  it('переименование меняет только имя; ссылка на функцию стабильна', async () => {
    const { result } = track()
    await act(() => result.current.handleLogin({ id: 'u2', name: 'Саня', role: 'admin' }))
    const fn = result.current.handleRenamed
    act(() => result.current.handleRenamed('Александр'))
    expect(result.current.user).toEqual({ id: 'u2', name: 'Александр', role: 'admin' })
    expect(result.current.handleRenamed).toBe(fn)
  })
})
