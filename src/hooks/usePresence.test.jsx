// @vitest-environment jsdom
// «В сети» (hooks/usePresence.js; покрытие тестами 20.10.2026: ветки 17 %): отметка «я тут» и
// опрос — только пока приложение на экране; свернули — тишина, вернулись — сразу; пол из
// ростера для «был/была».
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { usePresence, usePresenceHeartbeat, useRosterSex } from './usePresence.js'
import { refreshPresence, markPresenceTab } from '../db/presence.js'
import { touchDomainMigration } from '../db/domainMigrationStatus.js'
import { getUsers } from '../db/repo.js'
vi.mock('../db/domainMigrationStatus.js', () => ({ touchDomainMigration: vi.fn() }))

// Снимок — один и тот же объект, как у настоящего стора (иначе useSyncExternalStore зациклится).
const SNAP = vi.hoisted(() => new Map([['u1', '2026-10-20T10:00:00Z']]))
vi.mock('../db/presence.js', () => ({
  getPresence: () => SNAP,
  subscribePresence: () => () => {},
  refreshPresence: vi.fn(),
  markPresenceTab: vi.fn(),
  FETCH_EVERY_MS: 4000,
  TAB_HEARTBEAT_MS: 10_000,
  TOUCH_EVERY_MS: 120_000,
}))
vi.mock('../db/repo.js', () => ({ getUsers: vi.fn() }))
vi.mock('dexie-react-hooks', () => ({
  useLiveQuery: (query) => query(),
}))

let hidden = false
beforeEach(() => {
  vi.useFakeTimers()
  hidden = false
  Object.defineProperty(document, 'hidden', { get: () => hidden, configurable: true })
})
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })

const setHidden = (v) => { hidden = v; document.dispatchEvent(new Event('visibilitychange')) }

describe('usePresenceHeartbeat', () => {
  it('сразу и по таймеру; свернуто — молчит; вернулись и «снова онлайн» — сразу', () => {
    const { unmount } = renderHook(() => usePresenceHeartbeat('me'))
    const tab = markPresenceTab.mock.calls[0][1]
    expect(markPresenceTab).toHaveBeenLastCalledWith('me', tab, 1, true)
    vi.advanceTimersByTime(10_000)
    expect(markPresenceTab).toHaveBeenLastCalledWith('me', tab, 2, true)
    setHidden(true)
    window.dispatchEvent(new Event('pagehide'))
    vi.advanceTimersByTime(120_000)
    expect(markPresenceTab).toHaveBeenCalledTimes(3)
    expect(markPresenceTab).toHaveBeenLastCalledWith('me', tab, 3, false)
    setHidden(false)
    window.dispatchEvent(new Event('online'))
    expect(markPresenceTab).toHaveBeenLastCalledWith('me', tab, 5, true)
    unmount()
    vi.advanceTimersByTime(120_000)
    expect(markPresenceTab).toHaveBeenLastCalledWith('me', tab, 6, false)
    expect(touchDomainMigration).toHaveBeenCalledTimes(3)
  })
})

describe('usePresence / useRosterSex', () => {
  it('отметки из снимка, опрос по таймеру', () => {
    const { result } = renderHook(() => usePresence('me'))
    expect(result.current.get('u1')).toBe('2026-10-20T10:00:00Z')
    expect(refreshPresence).toHaveBeenCalledWith('me')
    vi.advanceTimersByTime(4000)
    expect(refreshPresence).toHaveBeenCalledTimes(2)
  })
  it('пол — только у кого задан', () => {
    vi.mocked(getUsers).mockReturnValueOnce([{ id: 'u1', sex: 'f' }, { id: 'u2', sex: null }, { id: 'u3', sex: 'm' }])
    const { result } = renderHook(() => useRosterSex())
    expect([...result.current]).toEqual([['u1', 'f'], ['u3', 'm']])
  })

  it('пока ростер не загружен, сведения о поле отсутствуют', () => {
    const { result } = renderHook(() => useRosterSex())
    expect(result.current.size).toBe(0)
  })
})
