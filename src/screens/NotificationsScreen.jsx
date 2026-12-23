import Chevron from '../components/ui/Chevron.jsx'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { getNotifications, getSeenAt, markAllSeen } from '../db/notifications.js'
import { cmpIsoAsc } from '../lib/cmp.js'
import { fmtWhen } from '../lib/dates.js'
import { fmtMetricValue, fmtRecordValue } from '../lib/metric.js'
import CardsSkeleton from '../components/ui/CardsSkeleton.jsx'
import BackButton from '../components/ui/BackButton.jsx'
import { getUsers } from '../db/repo.js'
import { byGender } from '../lib/gender.js'
import { filterNotifs, activeCategories } from '../lib/notifFilter.js'
import { plural } from '../lib/plural.js'
import { syncNow } from '../db/sync.js'
import { myUnreadReplies } from '../lib/feedbackApi.js'
import { usePullToRefresh } from '../hooks/usePullToRefresh.js'
import { useAliveRef } from '../hooks/useAliveRef.js'
import PullIndicator from '../components/ui/PullIndicator.jsx'

// Экран «Уведомления»: личные рекорды и кто обходит тебя в кругу (ТЗ §4.5, MVP).
// Вложенный роут — шапка с общей круглой BackButton, как у остальных вложенных
// экранов (РЕВЬЮ-КОДА-2026-10-02). onBack — вернуться туда, откуда открыли.
// onOpenFeedback(id) — ответ разработчика ведет на свое обращение (v6.12.0).
// onOpenWorkout(workoutId, thread) — реакция и комментарий ведут в Ленту к тренировке, комментарий — с раскрытой
// веткой (26.10.2026, fb_9c8b8517: тапом нельзя было перейти к сообщению). thread — id комментария (ветка
// открыта на нем, fb_2277554b), true — просто открыть ветку, false — только карточка.
const OPENS_WORKOUT = new Set(['reaction', 'comment', 'comment_react'])
export default function NotificationsScreen({ user, onBack, onOpenFeedback, onOpenWorkout }) {
  const list = useLiveQuery(() => getNotifications(user.id), [user.id], undefined)
  // Пол участников из ростера — род глаголов («оценила», «обошла», «дотянула»), v6.2.5.
  const roster = useLiveQuery(() => getUsers(), [], [])
  const sexOf = (id) => (roster ?? []).find((u) => u.id === id)?.sex ?? null
  const mySexNow = sexOf(user.id)
  const loading = list === undefined
  // useMemo, а не голое `list ?? []`: при загрузке (list===undefined) `?? []` давал
  // бы НОВЫЙ [] на каждый рендер → deps эффекта «пометить прочитанным» менялись бы
  // вхолостую. Мемо-обертка держит ссылку стабильной, пока list не приедет.
  const items = useMemo(() => list ?? [], [list])

  // Метка «было прочитано до открытия» фиксируется один раз на маунте — по ней
  // подсвечиваем непрочитанные. Затем двигаем метку вперед (бейдж гаснет).
  const seenRef = useRef('')
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let alive = true
    getSeenAt(user.id).then((s) => {
      if (alive) {
        seenRef.current = s
        setReady(true)
      }
    }).catch(() => { if (alive) setReady(true) }) // без метки — просто без подсветки
    return () => { alive = false }
  }, [user.id])

  // Как только список и метка готовы — помечаем все прочитанным (один раз).
  const marked = useRef(false)
  useEffect(() => {
    if (!ready || loading || marked.current) return
    marked.current = true
    // Отметка «прочитано» — не критична: сбой базы не должен всплывать необработанным (UI-ревью 23.10).
    Promise.resolve(markAllSeen(user.id, items)).catch(() => {})
  }, [ready, loading, items, user.id])

  // Непрочитанные и «прочитано» считаем по ПОЛНОМУ списку — фильтр-чипы влияют
  // только на рендер, но не гасят бейдж выборочно.
  const unreadCount = items.filter((n) => cmpIsoAsc(seenRef.current, n.at) < 0).length

  // Фильтр-чипы: показываем только реально присутствующие категории. Если
  // выбранная категория опустела (данные изменились) — откатываемся на «Все».
  const [filter, setFilter] = useState('all')
  const cats = activeCategories(items)
  const activeFilter = cats.some((c) => c.key === filter) ? filter : 'all'
  const shown = filterNotifs(items, activeFilter)

  // «Потянуть вниз» (fb_fd2caf4e): синк тянет свои тренировки и Ленту с реакциями на комментарии,
  // myUnreadReplies — ответы на обращения; список пересоберется сам (useLiveQuery). Офлайн — нечего тянуть.
  const rootRef = useRef(null)
  const aliveRef = useAliveRef()
  const [refreshing, setRefreshing] = useState(false)
  const refresh = useCallback(async () => {
    if (!navigator.onLine) return
    setRefreshing(true)
    try {
      await Promise.all([syncNow(user.id), myUnreadReplies(user.id)])
    } catch { /* сбой синка видно в его статусе; список остается прежним */ } finally {
      if (aliveRef.current) setRefreshing(false)
    }
  }, [user.id, aliveRef])
  const ptr = usePullToRefresh(rootRef, refresh, refreshing)

  return (
    <div className="screen notif-screen" ref={rootRef}>
      <PullIndicator {...ptr} />
      <div className="admin-head">
        <BackButton onClick={onBack} />
        <h2 className="admin-title">Уведомления</h2>
      </div>
      <p className="muted sub">Рекорды, реакции и комментарии друзей, обгоны в круге и ответы на обращения</p>

      {loading && <CardsSkeleton cards={4} />}

      {!loading && items.length === 0 && (
        <p className="muted empty">Пока тихо. Новые рекорды появятся здесь 💪</p>
      )}

      {!loading && items.length > 0 && (
        <div className="muted notif-count">
          {unreadCount > 0 ? `${unreadCount} ${plural(unreadCount, 'новое', 'новых', 'новых')}` : 'все прочитано'}
        </div>
      )}

      {/* Переносом, а не прокруткой: последний чип у края читался обрезанным (fb_3289040f). */}
      {!loading && cats.length > 2 && (
        <div className="chips wrap" role="group" aria-label="Фильтр уведомлений">
          {cats.map((c) => (
            <button
              key={c.key}
              type="button"
              aria-pressed={activeFilter === c.key}
              className={'chip' + (activeFilter === c.key ? ' active' : '')}
              onClick={() => setFilter(c.key)}
            >
              {c.label}
            </button>
          ))}
        </div>
      )}

      {shown.map((n) => {
        const unread = cmpIsoAsc(seenRef.current, n.at) < 0
        const icon =
          n.type === 'mine' ? '🏆'
          : n.type === 'goal' ? '🎯'
          : n.type === 'reaction' ? (n.emojis?.[0] ?? '👏')
          : n.type === 'comment_react' ? (n.emoji ?? '❤️')
          : n.type === 'comment' ? (n.mode === 'reply' ? '↩️' : '💬')
          : n.type === 'insight' ? (n.emoji ?? '💡')
          : n.type === 'badge' ? (n.emoji ?? '🏅')
          : n.type === 'feedback' ? '💬'
          : '🔥'
        const opens = Boolean(onOpenWorkout && n.workoutId && OPENS_WORKOUT.has(n.type))
        const cls = 'notif ' + n.type + (unread ? ' unread' : ' read') + (opens ? ' notif-tap' : '')
        const Tag = opens ? 'button' : 'div'
        return (
          <Tag key={n.id} className={cls} {...(opens ? {
            type: 'button', onClick: () => onOpenWorkout(n.workoutId, n.type === 'reaction' ? false : (n.commentId ?? true)),
          } : {})}>
            <div className="n-icon" aria-hidden="true">{icon}</div>
            <div className="n-body">
              {n.type === 'mine' && (
                <>
                  <div className="n-title">
                    Личный рекорд · <span className="hl">{n.name}</span>
                  </div>
                  <div className="n-text">
                    Новый максимум: <b>{fmtRecordValue(n.metric, n.value, n.load)}</b>
                    {n.prev > 0 && ` (прошлый — ${fmtRecordValue(n.metric, n.prev, n.prevLoad)})`}
                  </div>
                </>
              )}
              {n.type === 'goal' && (
                <>
                  <div className="n-title">
                    Цель достигнута · <span className="hl">{n.name}</span>
                  </div>
                  <div className="n-text">
                    Ты {byGender(mySexNow, 'дотянул', 'дотянула')} до цели: <b>{fmtMetricValue(n.metric, n.value)}</b>
                  </div>
                </>
              )}
              {n.type === 'reaction' && (
                <>
                  <div className="n-title">
                    Реакция на тренировку · <span className="hl">{n.who}</span>
                  </div>
                  <div className="n-text">
                    {byGender(sexOf(n.whoId), 'Оценил', 'Оценила')} твою тренировку: <b>{(n.emojis ?? []).join(' ')}</b>
                  </div>
                </>
              )}
              {n.type === 'comment_react' && (
                <>
                  <div className="n-title">
                    Реакция на комментарий · <span className="hl">{n.who}</span>
                  </div>
                  <div className="n-text">
                    {byGender(sexOf(n.whoId), 'Оценил', 'Оценила')} твой комментарий: <b>{n.emoji}</b>
                    {n.text && <span className="n-quote"> «{n.text}»</span>}
                  </div>
                </>
              )}
              {n.type === 'comment' && (
                <>
                  <div className="n-title">
                    {n.mode === 'reply' ? 'Ответ на комментарий' : 'Комментарий к тренировке'} · <span className="hl">{n.who}</span>
                  </div>
                  <div className="n-text n-quote">«{n.text}»</div>
                </>
              )}
              {n.type === 'insight' && (
                <>
                  <div className="n-title">Вывод</div>
                  <div className="n-text">{n.text}</div>
                </>
              )}
              {n.type === 'badge' && (
                <>
                  <div className="n-title">
                    Новое достижение · <span className="hl">{n.name}</span>
                  </div>
                  <div className="n-text">Бейдж получен 🎉</div>
                </>
              )}
              {n.type === 'feedback' && (
                <>
                  <div className="n-title">
                    Ответ разработчика{n.status === 'resolved' ? ' · решено' : n.status === 'declined' ? ' · не будем делать' : ''}
                  </div>
                  <div className="n-text">
                    {n.text || (n.photos > 0 ? '📎 Ответ со скриншотом' : '')}
                  </div>
                  {onOpenFeedback && (
                    <button type="button" className="link-btn n-open" onClick={() => onOpenFeedback(n.feedbackId)}>
                      Открыть обращение <Chevron inline size={16} />
                    </button>
                  )}
                </>
              )}
              {n.type === 'beaten' && (
                <>
                  <div className="n-title">Твой рекорд побит</div>
                  <div className="n-text">
                    <b>{n.who}</b> {byGender(sexOf(n.whoId), 'обошел', 'обошла')} тебя в «{n.name}»: <b>{fmtMetricValue(n.metric, n.value)}</b>
                    {` (твой ${fmtMetricValue(n.metric, n.myValue)})`}
                  </div>
                </>
              )}
              <div className="n-time">{fmtWhen(n.at)}</div>
            </div>
            {opens && <Chevron className="n-chev" />}
            {unread && <span className="n-dot" aria-hidden="true" />}
          </Tag>
        )
      })}
    </div>
  )
}
