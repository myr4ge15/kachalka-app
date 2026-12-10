import PhaseTag from '../components/workout/PhaseTag.jsx'
import Chevron from '../components/ui/Chevron.jsx'
import MenuRow from '../components/ui/MenuRow.jsx'
import { useEffect, useRef, useState, useCallback, useMemo } from 'react'
import { useRevealFocus } from '../hooks/useRevealFocus.js'
import { useLiveQuery } from 'dexie-react-hooks'
import { getCachedFeed, fetchFeed } from '../db/feed.js'
import { getUsers, toggleReaction } from '../db/repo.js'
import { ratingRailHidden } from '../db/disciplines.js'
import { syncNow } from '../db/sync.js'
import { onOnline, onResume, onReselect } from '../lib/appEvents.js'
import { fmtWhen, fmtAgo } from '../lib/dates.js'
import SetsCells from '../components/workout/SetsCells.jsx'
import { fmtSet, fmtNum } from '../lib/metric.js'
import { vibrate, HAPTIC } from '../lib/haptics.js'
import { usePullToRefresh } from '../hooks/usePullToRefresh.js'
import PullIndicator from '../components/ui/PullIndicator.jsx'
import Leaderboard from './Leaderboard.jsx'
import Avatar from '../components/ui/Avatar.jsx'
import CardsSkeleton from '../components/ui/CardsSkeleton.jsx'
import FeedPrBadge, { prForEntry } from '../components/social/FeedPrBadge.jsx'
import WorkoutSocial from '../components/social/WorkoutSocial.jsx'
import { useSpinPhase } from '../hooks/useSpinPhase.js'
import { usePresence } from '../hooks/usePresence.js'
import { useViewAllExtra } from '../hooks/useViewAll.js'
import { isOnline } from '../lib/presence.js'
import EmptyHint from '../components/ui/EmptyHint.jsx'

// Рейтинг над постами на телефоне — свернут по умолчанию (v6.11.1): раньше он
// всегда стоял раскрытым и отодвигал саму ленту. Выбор помним на устройстве для
// каждой учетки. На десктопе рейтинг — сайдбар, там он всегда виден (CSS).
const railKey = (userId) => `gym_app_feed_rating_open_${userId}`
function readRailOpen(userId) {
  try { return localStorage.getItem(railKey(userId)) === '1' } catch { return false }
}
function writeRailOpen(userId, open) {
  try { localStorage.setItem(railKey(userId), open ? '1' : '0') } catch { /* приватный режим */ }
}

// flashId — id тренировки, к которой привел пуш о реакции (v6.7.3): ее карточка
// коротко подсвечивается акцентом, чтобы было видно, какую оценили.
const OFFLINE_EMPTY = 'Лента недоступна офлайн. Подключись к сети.'

// thread — { workoutId, commentId, seq }: пуш или уведомление о комментарии (19.10.2026) — у этой тренировки
// ветка открыта, на комментарии commentId (fb_2277554b); новый seq — открыть заново.
export default function FeedScreen({ user, onOpenMember, flashId = null, thread = null, onDismissThread, onOpenCircle, onOpenFriends }) {
  // Кэш ленты (офлайн-доступен, обновляется мгновенно при фоновой подтяжке).
  const feed = useLiveQuery(() => getCachedFeed(), [], undefined)

  // Аватары участников — из кэша пользователей (по user_id строки ленты).
  const users = useLiveQuery(() => getUsers(), [], [])
  const railHidden = useLiveQuery(() => ratingRailHidden(), [user.id], false) === true
  // Режим админа «Видеть всех»: кого видно только из-за него — метка и без действий.
  const outside = useViewAllExtra()
  const observerMembers = useViewAllExtra({ activeOnly: true })
  const avatarById = useMemo(() => {
    const m = new Map()
    for (const u of users ?? []) m.set(u.id, u.avatar_url)
    return m
  }, [users])
  // «В сети» (v8.6.0) — точка на аватарке автора карточки.
  const presence = usePresence(user.id)
  // Свое имя (для оптимистичной строки реакций). Из ростра, фолбэк — user.name.
  const myName = useMemo(
    () => (users ?? []).find((u) => u.id === user.id)?.name ?? user.name ?? 'Ты',
    [users, user.id, user.name]
  )
  const me = useMemo(
    () => ({ id: user.id, name: myName, avatar: avatarById.get(user.id) ?? null }),
    [user.id, myName, avatarById]
  )
  const [refreshing, setRefreshing] = useState(false)
  const spinStyle = useSpinPhase(refreshing) // стрелка в такт синку в шапке (v6.3.6)
  const [error, setError] = useState(null)
  // Когда лента последний раз успешно обновлялась (мс) + тикающее «сейчас», чтобы
  // метка «обновлено N назад» освежалась без действий пользователя.
  const [updatedAt, setUpdatedAt] = useState(null)
  const [nowTick, setNowTick] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNowTick(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])

  const loading = feed === undefined
  const list = feed ?? []

  const [railOpen, setRailOpen] = useState(() => readRailOpen(user.id))
  // Рейтинг, раскрытый тапом, — в видимую область (v8.0.1); сохраненное раскрытие при входе — нет.
  const [railReveal, setRailReveal] = useState(null)
  const railRef = useRevealFocus(railReveal, { block: 'nearest' })
  const toggleRail = () => {
    setRailReveal(railOpen ? null : {})
    setRailOpen((open) => { writeRailOpen(user.id, !open); return !open })
  }

  // Тап по реакции: оптимистично (очередь + правка кэша ленты), затем отправка.
  const onReact = useCallback((workoutId, kind, mine) => {
    // Тактильный отклик на постановку реакции (не на снятие) — легкое касание.
    if (!mine) vibrate(HAPTIC.tap)
    toggleReaction({ userId: user.id, userName: myName, workoutId, kind, mine })
      .then(() => { if (navigator.onLine) syncNow(user.id) })
      .catch(() => { /* оптимистичная правка уже в кэше; синк догонит позже */ })
  }, [user.id, myName])

  // Свежий список держим в ref, чтобы стабильный refresh не ловил устаревшее
  // значение list из замыкания первого рендера.
  const listRef = useRef(list)
  listRef.current = list

  // Guard от setState после размонтирования: экран рвется на смене вкладки
  // (key={tab} в App), а fetchFeed может дорезолвиться позже (как в Profile/Admin).
  const aliveRef = useRef(true)
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false } }, [])

  const refresh = useCallback(async () => {
    if (!navigator.onLine) {
      setError(OFFLINE_EMPTY)
      return
    }
    setRefreshing(true)
    setError(null)
    try {
      await fetchFeed(user.id, undefined, { refreshRecords: true })
      if (!aliveRef.current) return
      setUpdatedAt(Date.now())
      setNowTick(Date.now())
    } catch {
      if (aliveRef.current) setError('Не удалось загрузить ленту')
    } finally {
      if (aliveRef.current) setRefreshing(false)
    }
  }, [user.id])

  // Обновляем при входе на экран, возврате вкладки и появлении сети
  // (подписки — через общий хаб событий, см. lib/appEvents.js).
  useEffect(() => {
    refresh()
    const off1 = onResume(refresh)
    const off2 = onOnline(refresh)
    // Повторный тап по вкладке «Лента» → обновляем (как pull-to-refresh, но тапом).
    const off3 = onReselect((t) => { if (t === 'feed') refresh() })
    return () => { off1(); off2(); off3() }
  }, [refresh])

  // Pull-to-refresh: жест «потянуть вниз» у самого верха Ленты → тот же refresh (hooks/usePullToRefresh.js).
  const rootRef = useRef(null)
  const ptr = usePullToRefresh(rootRef, refresh, refreshing)

  return (
    <div className="screen feed-screen" ref={rootRef}>
      <PullIndicator {...ptr} />
      <div className="feed-head">
        <h2 className="screen-title tab-title">Лента</h2>
        {/* v6.2.2: только иконка — большая «таблетка» с текстом спорила с заголовком.
            Свежесть («обновлено 5 мин назад») переехала в подзаголовок. */}
        {/* Свежесть — рядом с кнопкой, а не в подзаголовке (v6.3.3): при смене
            «обновляется…» ↔ «обновлено только что» текст подзаголовка перескакивал.
            Здесь он прижат вправо к кнопке и меняется на месте. */}
        {(refreshing || updatedAt) && (
          <span className="feed-fresh">
            {refreshing ? 'обновляется…' : `обновлено ${fmtAgo(updatedAt, nowTick)}`}
          </span>
        )}
        <button
          className="feed-refresh"
          onClick={refresh}
          disabled={refreshing}
          aria-label={refreshing ? 'Обновляется' : 'Обновить ленту'}
          title="Обновить ленту"
        >
          <svg className={refreshing ? 'feed-refresh-ico spin' : 'feed-refresh-ico'} style={spinStyle} viewBox="0 0 24 24" width="20" height="20"
            fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v7h-7" />
          </svg>
        </button>
      </div>
      {/* v9.0.0: видимость у всех одна — друзья и участники кругов («Друзья», этап 2);
          «приватного режима с доступом от админа» в Ленте больше нет. */}
      <p className="muted sub">Тренировки друзей и участников твоих кругов</p>

      {/* Десктоп (≥900px) раскладывает это в две колонки: посты слева, рейтинг
          в правом сайдбаре. На мобиле — один столбец, рейтинг сверху (.feed-rail
          order:-1), как было раньше. */}
      <div className={railHidden ? 'feed-layout feed-layout--solo' : 'feed-layout'}>
        <div className="feed-main">
          {error && !loading && <div className={list.length ? 'banner' : 'banner error'} role="status">
            <span>{list.length ? 'Показаны сохранённые тренировки' : error}</span>{' '}
            <button className="link-btn" onClick={refresh} disabled={refreshing}>{list.length ? 'Обновить' : 'Повторить'}</button>
          </div>}

          {loading && <CardsSkeleton cards={3} height={120} />}

          {!loading && list.length === 0 && !error && !refreshing && (
            <>
              <EmptyHint emoji="👥" title="Лента друзей">
                Здесь появляются тренировки друзей и участников твоих кругов — на них можно ставить
                реакции. Пока пусто: добавь друзей или вступи в круг.
              </EmptyHint>
              <div className="fc-actions feed-empty-acts">
                {onOpenFriends && <button type="button" className="btn primary" onClick={onOpenFriends}>Друзья</button>}
                {onOpenCircle && <button type="button" className="btn ghost" onClick={onOpenCircle}>Мой круг</button>}
              </div>
            </>
          )}

          {list.map((w) => {
        const isMe = w.user_id === user.id
        const out = outside.has(w.user_id)
        return (
          <div key={w.id} className={`card feed-card${w.id === flashId ? ' feed-card--flash' : ''}`} data-anchor-box="">
            {/* Тап по автору — его профиль (v6.7.0; свой — обычный Профиль). */}
            <button
              type="button"
              className="feed-card-head feed-card-head-btn"
              data-anchor={`feed-${w.id}`}
              onClick={() => onOpenMember?.(w.user_id, `feed-${w.id}`)}
              aria-label={isMe ? 'Открыть мой профиль' : `Открыть профиль: ${w.user_name}`}
            >
              <Avatar name={w.user_name} url={avatarById.get(w.user_id)} className="avatar"
                online={!isMe && isOnline(presence.get(w.user_id))} />
              <div className="feed-who">
                <div className="feed-name">
                  {w.user_name}
                  {isMe && <span className="feed-me">я</span>}
                  {out && <span className="feed-me feed-out">вне круга</span>}
                </div>
                <div className="muted feed-when">{fmtWhen(w.performed_at)}</div>
              </div>
              {/* Шеврон — подсказка, что шапка ведет в профиль (v6.7.1). */}
              {onOpenMember && (
                <Chevron className="go-chev" />
              )}
            </button>

            <ul className="history-list">
              {w.entries.map((e, i) => (
                <li key={e.exercise_id ?? e.name ?? i} className="history-ex">
                  <span className="history-ex-name"><PhaseTag entry={e} />{e.name}{prForEntry(w, e) && <> <FeedPrBadge pr={prForEntry(w, e)} /></>}</span>
                  <span className="history-ex-sets">
                    {e.loadGain ? e.sets.map((set, index) => <span key={index}>
                      {index > 0 && ', '}{fmtSet(e.metric, set)}
                      {index === e.loadGain.index && <strong className="feed-load-gain">
                        +{fmtNum(e.loadGain.delta)} {set.load_input.unit === 'block' ? 'повт.' : 'lb'}
                      </strong>}
                    </span>) : <SetsCells metric={e.metric} sets={e.sets} />}
                  </span>
                </li>
              ))}
            </ul>

            <div className="muted feed-foot">
              {/* Тоннаж — только если он есть: у тренировки из одних подтягиваний/планки
                  «0 кг тоннаж» выглядит как ошибка (v7.2.1). */}
              {w.exCount} упр. · {w.setCount} подх.{w.tonnage > 0 ? ` · ${w.tonnage.toLocaleString('ru-RU')} кг тоннаж` : ''}
            </div>

            <WorkoutSocial
              key={w.id === thread?.workoutId ? `${w.id}-thread-${thread.seq}` : w.id}
              workout={w}
              me={me}
              isMe={isMe}
              authorAvatar={avatarById.get(w.user_id) ?? null}
              onReact={(kind, mine) => onReact(w.id, kind, mine)}
              onOpenMember={onOpenMember ? (uid, scrollTop) => onOpenMember(uid, `feed-${w.id}`, { workoutId: w.id, scrollTop }) : undefined}
              openThread={w.id === thread?.workoutId}
              onDismissThread={w.id === thread?.workoutId ? () => onDismissThread?.(thread) : undefined}
              focusCommentId={w.id === thread?.workoutId ? thread.commentId : null}
              initialScrollTop={w.id === thread?.workoutId ? thread.scrollTop : undefined}
              readOnly={out}
              observerMembers={observerMembers}
            />
          </div>
        )
          })}
        </div>

        {/* Рейтинг: общий — не приватным, доски кругов — участникам кругов, приватному без
            круга — подсказка «Мой круг» (DisciplineLeaderboard, «Мой круг» 07.10.2026). */}
        {/* hidden, а не размонтирование: Leaderboard обновляет каталог, и добавленные дисциплины вернут строку. */}
        <aside ref={railRef} className="feed-rail" data-open={railOpen ? '1' : '0'} hidden={railHidden}>
            {/* v6.12.0: строка-кнопка как «Настройки»/«Пригласить» в Профиле — мелкий
                серый заголовок с треугольником было еле видно. */}
            <MenuRow kind="expand" icon="trophy" title="Рейтинг" className="feed-rail-toggle" open={railOpen}
              onClick={toggleRail} />
            {/* Свернутый рейтинг не размонтируем: данные уже подгружены, раскрытие
                мгновенное, а на десктопе он виден всегда. */}
            <div className="feed-rail-body">
              <Leaderboard user={user} onOpenMember={onOpenMember} onOpenCircle={onOpenCircle} />
            </div>
        </aside>
      </div>
    </div>
  )
}
