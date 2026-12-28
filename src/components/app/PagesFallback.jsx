import { IS_BETA } from '../../lib/appVersion.js'
import { useEffect, useState } from 'react'
import { prepareDomainMigration, pagesRoute, PAGES_URL } from '../../db/domainMigrationStatus.js'

// Отложим автоматический переход, если пользователь уже начал что-то делать.
export default function PagesFallback({ userId, messages }) {
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let stopped = false
    let busy = false
    let interrupted = false
    function interrupt() { interrupted = true }
    function available() {
      return !stopped && !interrupted && navigator.onLine && !document.hidden &&
        !document.querySelector('[role="dialog"], dialog[open], input:focus, textarea:focus, [contenteditable]:focus')
    }
    async function check() {
      if (busy) return
      interrupted = false
      if (!available()) return
      busy = true
      try {
        const route = await pagesRoute(userId)
        if (!available()) return
        if (!route) { setNotice(IS_BETA ? 'Проверь доступ к Supabase и GitHub Pages.' : ''); return }
        const result = await prepareDomainMigration(userId, route)
        if (!available()) return
        if (result === 'ready' && IS_BETA) {
          setNotice(route === 'managed' ? 'Плановый переезд проверен.' : 'Аварийный переход проверен.')
        } else if (result === 'ready') window.location.replace(PAGES_URL + '?fallback=1')
        else setNotice(messages[result])
      } catch {
        if (available()) setNotice(messages.error)
      } finally { busy = false }
    }
    function visibility() {
      if (document.hidden) interrupt()
      else check()
    }
    const timer = setInterval(check, 300000)
    window.addEventListener('online', check)
    window.addEventListener('pointerdown', interrupt)
    window.addEventListener('keydown', interrupt)
    document.addEventListener('visibilitychange', visibility)
    check()
    return () => {
      stopped = true
      clearInterval(timer)
      window.removeEventListener('online', check)
      window.removeEventListener('pointerdown', interrupt)
      window.removeEventListener('keydown', interrupt)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [userId, messages])
  if (!notice) return null
  return <aside className="domain-migration" role="status">{IS_BETA ? 'Бета. Адрес не меняется.' : 'Переход на запасной адрес отложен.'} {notice}</aside>
}
