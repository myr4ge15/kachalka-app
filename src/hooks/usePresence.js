import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { newId } from '../db/local.js'
import { getUsers } from '../db/repo.js'
import { getPresence, refreshPresence, subscribePresence, markPresenceTab, TAB_HEARTBEAT_MS, FETCH_EVERY_MS, TOUCH_EVERY_MS } from '../db/presence.js'
import { touchDomainMigration } from '../db/domainMigrationStatus.js'

// Пока приложение на экране — раз в period зовем fn; при возврате в приложение и
// появлении сети — сразу. Скрытую вкладку не дергаем.
function useWhileVisible(fn, period, deps) {
  useEffect(() => {
    let timer = null
    const tick = () => { if (!document.hidden) fn() }
    const start = () => { clearInterval(timer); timer = setInterval(tick, period) }
    const onVisible = () => { if (!document.hidden) { fn(); start() } else clearInterval(timer) }
    tick()
    start()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', tick)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
}

// «Я тут» (v8.6.0): App ставит один раз на вошедшего.
export function usePresenceHeartbeat(userId) {
  useWhileVisible(() => touchDomainMigration(userId), TOUCH_EVERY_MS, [userId])
  useEffect(() => {
    if (!userId) return
    const tab = newId()
    let revision = 0
    let timer
    let active = false
    const mark = visible => { void markPresenceTab(userId, tab, ++revision, visible) }
    const hide = () => {
      clearInterval(timer)
      if (active) mark(false)
      active = false
    }
    const resume = () => {
      if (document.hidden) { hide(); return }
      clearInterval(timer)
      active = true
      mark(true)
      timer = setInterval(() => mark(true), TAB_HEARTBEAT_MS)
    }
    resume()
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', resume)
    window.addEventListener('online', resume)
    return () => {
      hide()
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', resume)
      window.removeEventListener('online', resume)
    }
  }, [userId])
}

// Отметки видимых участников — Map(userId → last_seen_at). Экраны с аватарками друзей.
export function usePresence(userId) {
  const presence = useSyncExternalStore(subscribePresence, getPresence, getPresence)
  useWhileVisible(() => { refreshPresence(userId) }, FETCH_EVERY_MS, [userId])
  return presence
}

// Пол из ростера — Map(userId → 'm'|'f'): «был»/«была» вместо «был(а)» в списках друзей
// и участников круга (обращение fb_242bb1bb; MemberScreen берет пол так же — из ростера).
export function useRosterSex() {
  const roster = useLiveQuery(() => getUsers(), [], [])
  return useMemo(() => new Map((roster ?? []).filter((u) => u.sex).map((u) => [u.id, u.sex])), [roster])
}
