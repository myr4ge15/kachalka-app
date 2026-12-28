import { IS_BETA } from '../../lib/appVersion.js'
import { useEffect, useState } from 'react'
import { prepareDomainMigration, pagesRoute, PAGES_URL } from '../../db/domainMigrationStatus.js'

const stages = {
  session: ['Проверяем вход…', 'Не удалось подтвердить вход. Войди в бету еще раз.'],
  route: ['Получаем режим переезда из Supabase…', 'Не удалось получить режим переезда из Supabase.'],
  pages: ['Проверяем доступность GitHub Pages…', 'Не удалось получить версию приложения с GitHub Pages.'],
  sync: ['Синхронизируем данные и проверяем черновики…', 'Не удалось проверить данные на устройстве.'],
  confirm: ['Повторно проверяем GitHub Pages и ждем подтверждения сервера…', 'Не удалось подтвердить переход.'],
  inspect: ['Проверяем, не появились ли новые правки…', 'Не удалось повторно проверить данные на устройстве.'],
}

function BetaCheck({ userId, messages }) {
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState({ stage: 'session' })
  useEffect(() => {
    let stopped = false
    let stage = 'session'
    function progress(next) {
      stage = next
      if (!stopped) setStatus({ stage })
    }
    function finish(result, passed = false) {
      if (!stopped) setStatus({ stage, result, passed })
    }
    async function run() {
      if (stopped) return
      if (!navigator.onLine) return finish(messages.offline)
      try {
        const route = await pagesRoute(userId, progress)
        if (stopped) return
        if (!route) return finish(stages[stage][1])
        progress('sync')
        const result = await prepareDomainMigration(userId, route, progress)
        if (result === 'ready') {
          finish(route === 'managed' ? 'Плановый переезд проверен.' : 'Аварийный переход проверен.', true)
        } else {
          finish(result === 'report' ? 'Не удалось повторно проверить GitHub Pages или получить подтверждение Supabase.' : messages[result] ?? stages[stage][1])
        }
      } catch { finish(stages[stage][1]) }
    }
    // Пропускаем первый размонтированный эффект StrictMode.
    void Promise.resolve().then(run)
    return () => { stopped = true }
  }, [attempt, userId, messages])

  return <aside className="domain-migration pages-check" aria-label="Проверка запасного адреса">
    <h3 className="sec-title">Проверка запасного адреса</h3>
    <small>Бета · адрес не изменится</small>
    <div role="status" aria-atomic="true">{status.result || stages[status.stage][0]}</div>
    {status.passed && <small>GitHub Pages доступен. Данные синхронизированы, сервер подтвердил переход.</small>}
    <button type="button" className="btn" disabled={!status.result} onClick={() => {
      setStatus({ stage: 'session' })
      setAttempt(n => n + 1)
    }}>Проверить еще раз</button>
  </aside>
}

export default function PagesFallback(props) {
  return IS_BETA ? <BetaCheck {...props} /> : <AutomaticFallback {...props} />
}

// Отложим автоматический переход, если пользователь уже начал что-то делать.
function AutomaticFallback({ userId, messages }) {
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
        if (!route) { setNotice(''); return }
        const result = await prepareDomainMigration(userId, route)
        if (!available()) return
        if (result === 'ready') window.location.replace(PAGES_URL + '?fallback=1')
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
  return <aside className="domain-migration" role="status">Переход на запасной адрес отложен. {notice}</aside>
}
