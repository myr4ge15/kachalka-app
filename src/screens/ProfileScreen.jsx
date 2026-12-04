import Icon from '../components/ui/Icon.jsx'
import MenuRow from '../components/ui/MenuRow.jsx'
import { plural } from '../lib/plural.js'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { getWorkouts, getCachedUser, setCachedSex, getProgSettings, setProgEnabled } from '../db/repo.js'
import { readGoals } from '../db/notifications.js'
import { getCachedLeaderboard } from '../db/leaderboard.js'
import { summarize } from '../lib/profileStats.js'
import { currentValues, evaluateBadges, BADGES } from '../lib/badges.js'
import { setSex, LoginError } from '../lib/auth.js'
import LogoutButton from '../components/app/LogoutButton.jsx'
import MemberInvites from '../components/social/MemberInvites.jsx'
import { getFriends } from '../db/friends.js'
import { groupFriends } from '../lib/friends.js'
import SexPicker from '../components/ui/SexPicker.jsx'
import { pushRowSubtitle } from '../lib/pushSupport.js'
import { usePushToggle } from '../hooks/usePushToggle.js'
import { myUnreadReplies } from '../lib/feedbackApi.js'
import CardsSkeleton from '../components/ui/CardsSkeleton.jsx'
import StatGrid from '../components/ui/StatGrid.jsx'
import PersonalRecords from '../components/progress/PersonalRecords.jsx'
import MonthlySummary from '../components/progress/MonthlySummary.jsx'
import { localYmd, monthOf, shiftMonth } from '../lib/calendar.js'
import { monthKey } from '../lib/monthlySummary.js'
import BackButton from '../components/ui/BackButton.jsx'
import { useEdgeSwipeBack } from '../hooks/useEdgeSwipeBack.js'
import { WHATS_NEW } from '../content/whatsNew.js'
import { hasUnopened, readMark, fmtWhatsNewDate, OPENED_KEY } from '../lib/whatsNew.js'
import { useAliveRef } from '../hooks/useAliveRef.js'
import ProfileHeader from '../components/profile/ProfileHeader.jsx'
import GoalsSection from '../components/profile/GoalsSection.jsx'
import DeadLetterAlert from '../components/profile/DeadLetterAlert.jsx'
import PinChangeForm from '../components/profile/PinChangeForm.jsx'
import LoginChangeForm from '../components/profile/LoginChangeForm.jsx'
import EmailPinSection from '../components/profile/EmailPinSection.jsx'
import RecoverySection from '../components/profile/RecoverySection.jsx'
import DeleteAccount from '../components/profile/DeleteAccount.jsx'
import BackupActions from '../components/profile/BackupActions.jsx'
import DeleteMyData from '../components/profile/DeleteMyData.jsx'
import AppVersionLink from '../components/profile/AppVersionLink.jsx'
import RestTimerToggle from '../components/profile/RestTimerToggle.jsx'
import { getBody } from '../db/body.js'
import { bodyRowSubtitle } from '../lib/body.js'
import { settleScroll } from '../lib/scrollBox.js'
import { onResume } from '../lib/appEvents.js'

// Экран «Профиль» (ЛК). Все про самого пользователя; пер-упражненческую
// аналитику не дублируем — рекорды уводят в «Прогресс». Считаем на клиенте из
// уже имеющихся денормализованных тренировок. Цель (фаза 2b) дополнительно
// уходит на сервер при сохранении, чтобы достижение увидел Telegram-бот.
//
// Блоки со своим состоянием (шапка, цели, PIN, бэкап, удаление, dead-letter) —
// components/profile/* (v6.14.1); здесь — сводка, навигация и слой Настроек.
//
// Пропсы: user, onLogout, onOpenProgress(exerciseId), onOpenFeed().
export default function ProfileScreen({ user, onLogout, onAccountDeleted, onOpenCircle, onOpenFriends, onOpenProgress, onOpenFeed, onRenamed, onOpenAdmin, onOpenMyExercises, onOpenAchievements, onOpenBody, onOpenAppearance, onOpenPushSettings, onOpenWhatsNew, onOpenFeedback, onMonthlyWorkouts, onMonthlyBusyChange, startInSettings = false, onStartInSettingsConsumed, contentRef, edgeSwipeOn = false, active = true }) {
  const workouts = useLiveQuery(() => getWorkouts(user.id), [user.id])
  const [monthlyMonth, setMonthlyMonth] = useState(null)
  const lastMonthKey = monthKey(shiftMonth(monthOf(new Date()), -1))
  const monthlyOptions = useMemo(() => [...new Set([lastMonthKey, ...(workouts ?? [])
    .filter((w) => !w._deleted && localYmd(w.performed_at) && localYmd(w.performed_at).slice(0, 7) <= lastMonthKey)
    .map((w) => localYmd(w.performed_at).slice(0, 7))])].sort().reverse().map((key) => {
    const [year, month] = key.split('-').map(Number)
    return { year, month: month - 1 }
  }), [workouts, lastMonthKey])
  useEffect(() => {
    onMonthlyBusyChange?.(Boolean(monthlyMonth))
    return () => onMonthlyBusyChange?.(false)
  }, [monthlyMonth, onMonthlyBusyChange])
  const goals = useLiveQuery(() => readGoals(user.id), [user.id])
  const myCached = useLiveQuery(() => getCachedUser(user.id), [user.id])
  // «Друзья»: входящие заявки — счетчик на строке (снимок fr_list, db/friends.js).
  const friendRows = useLiveQuery(() => getFriends(), [user.id], null)
  const friendRequests = groupFriends(friendRows).incoming.length
  // Тумблер автопрогрессии (рекомендации весов/повторов в тренировке).
  const progEnabled = useLiveQuery(() => getProgSettings(user.id).then((p) => p.enabled), [user.id], true)
  // «Вес и замеры»: подпись строки — дата последней записи, без цифр веса (lib/body.js).
  const body = useLiveQuery(() => getBody(user.id), [user.id], null)
  // Пуш-уведомления этого браузера (v6.6.0): здесь — только статус для строки
  // Настроек (v7.1.4), переключение — на экране «Пуш-уведомления».
  const push = usePushToggle(user.id)
  const loading = workouts === undefined

  const aliveRef = useAliveRef()

  const summary = useMemo(() => summarize(workouts ?? []), [workouts])
  const records = summary.personalRecords
  // Тизер достижений: сколько вех закрыто сейчас (из тех же тренировок; точные
  // даты/необратимость — уже на экране «Достижения»).
  const badgesEarned = useMemo(
    () => evaluateBadges(currentValues(workouts ?? []), {}).earned.length,
    [workouts]
  )

  // Место в лидерборде в СВОЕМ борде (мужской — жим, женский — ягодичный мостик).
  // Кэш Ленты/снимок, только чтение. { n, board } | null (до загрузки — null).
  // useLiveQuery над Dexie-кэшем: место само пересчитывается, когда pull освежает
  // снимок лидерборда, а не только на маунте экрана (прежний one-shot effect).
  // Не основатель в общем рейтинге не участвует — его строки там просто нет (v9.1.0).
  const place = useLiveQuery(async () => {
    try {
      const board = await getCachedLeaderboard()
      const inF = (board.female ?? []).findIndex((r) => r.user_id === user.id)
      if (inF >= 0) return { n: inF + 1, board: 'f' }
      const inM = (board.male ?? []).findIndex((r) => r.user_id === user.id)
      if (inM >= 0) return { n: inM + 1, board: 'm' }
      return null
    } catch { return null }
  }, [user.id], null)

  // «Настройки» — отдельный под-экран Профиля (v6.3.3): список сразу сверху, со
  // стрелкой «назад». Состояние (PIN-форма, пол, бэкап) живет здесь же, поэтому это
  // вид внутри ProfileScreen, а не отдельный роут App.
  // startInSettings — возврат из под-экрана Настроек (Оформление/Каталог/Обновления): сразу
  // показываем список Настроек, а не корень Профиля (v6.3.5), и гасим интент у App.
  const [settingsOpen, setSettingsOpen] = useState(startInSettings)
  const wnUnopened = hasUnopened(WHATS_NEW, readMark(OPENED_KEY))
  // Непрочитанный ответ разработчика на обращение (v6.11.0) — метка «ответ» у пункта
  // «Написать разработчику». С v6.12.0 пункт в корне Профиля (а не в Настройках) —
  // тянем при входе в Профиль; любая ошибка — просто без метки. Профиль остается в стеке
  // под «Обратной связью», поэтому перечитываем и при возврате наверх (active), и при
  // возврате в приложение — иначе прочитанный ответ висел меткой до перезапуска (UI-ревью 23.10).
  const [fbUnread, setFbUnread] = useState(0)
  useEffect(() => {
    if (!active) return undefined
    let live = true
    const load = () => { myUnreadReplies(user.id).then((n) => { if (live) setFbUnread(n) }) }
    load()
    const off = onResume(load)
    return () => { live = false; off() }
  }, [user.id, active])
  useEffect(() => {
    if (startInSettings) onStartInSettingsConsumed?.()
  }, [startInSettings, onStartInSettingsConsumed])

  // Свой пол (v6.2.0): оптимистично показываем выбор, откатываем при ошибке.
  const [sexPending, setSexPending] = useState(undefined) // undefined — нет правки
  const [sexErr, setSexErr] = useState('')
  const sexValue = sexPending !== undefined ? sexPending : (myCached?.sex ?? null)
  async function changeSex(next) {
    setSexErr('')
    setSexPending(next)
    try {
      const saved = await setSex(user.id, next)
      await setCachedSex(user.id, saved)
    } catch (e) {
      if (aliveRef.current) setSexErr(e instanceof LoginError ? e.message : 'Не удалось сохранить.')
    } finally {
      if (aliveRef.current) setSexPending(undefined)
    }
  }

  const settingsSurfaceRef = useRef(null)
  const profileSurfaceRef = useRef(null)
  useLayoutEffect(() => {
    const box = contentRef?.current
    if (!box) return undefined
    const top = settingsOpen ? 0 : Number(profileSurfaceRef.current?.dataset.scrollTop || 0)
    // v6.12.0 → v6.15.0: на iPhone позицию после commit перебивала инерция WebKit —
    // Настройки открывались внизу или пустыми до тапа. settleScroll гасит инерцию
    // и повторяет установку в следующем кадре (lib/scrollBox.js).
    return settleScroll(box, top)
  }, [settingsOpen, contentRef])

  function openSettings() {
    if (profileSurfaceRef.current) profileSurfaceRef.current.dataset.scrollTop = String(contentRef?.current?.scrollTop || 0)
    setSettingsOpen(true) // позицию ставит layout-эффект выше, уже после commit
  }
  function closeSettings() {
    setSettingsOpen(false) // PIN-форма и подтверждение удаления размонтируются вместе с Настройками
  }

  useEdgeSwipeBack(contentRef, settingsSurfaceRef, closeSettings, edgeSwipeOn && settingsOpen)

  // Вход на экран достижений/бейджей. Строки меню — общая MenuRow (26.10.2026, аудит оформления).
  const achievementsLink = (
    <section className="sec">
      {/* fb_242cee13: две строки — одной плашкой .menu-group, а не впритык друг к другу. */}
      <div className="menu-group">
      <MenuRow icon="trophy" title="Достижения" sub={`получено ${badgesEarned} из ${BADGES.length} бейджей`}
        onClick={() => onOpenAchievements?.()} />
      {/* «Вес и замеры» (PLAN-body-metrics.md): вход — только эта строка, без призывов. */}
      <MenuRow icon="scale" title="Вес и замеры" sub={bodyRowSubtitle(body)} onClick={() => onOpenBody?.()} />
      {workouts?.some((w) => !w._deleted) && <MenuRow icon="book" title="Итоги месяца" sub="прошлые месяцы и личные рекорды" onClick={() => setMonthlyMonth(monthlyOptions[0])} />}
      </div>
    </section>
  )

  const settingsView = (
      <div className="screen profile settings-screen">
        <div className="detail-head">
          <BackButton onClick={closeSettings} />
          <h2 className="screen-title detail-title">Настройки</h2>
        </div>
        {/* Проблема с отправкой — важный алерт: виден всегда, даже когда свернуто. */}
        <DeadLetterAlert userId={user.id} />

          <div className="actions">
            {/* «Что нового» (v6.4.0) — история обновлений; «новое», пока свежая запись не открыта. */}
            <MenuRow icon="sparkles" title="Что нового" highlight={wnUnopened} badge={wnUnopened ? 'новое' : null}
              sub={<><span className="version-number">v{WHATS_NEW[0]?.version}</span> · {fmtWhatsNewDate(WHATS_NEW[0]?.date)}</>}
              onClick={() => onOpenWhatsNew?.()} />
            <MenuRow icon="palette" title="Оформление" sub="акцентный цвет приложения" onClick={() => onOpenAppearance?.()} />
            <SexPicker value={sexValue} busy={sexPending !== undefined} error={sexErr} onChange={changeSex} />
            <MenuRow kind="switch" icon="trend" title="Рекомендации прогрессии" checked={progEnabled}
              sub="подсказка веса/повторений при добавлении упражнения"
              onClick={() => setProgEnabled(user.id, !progEnabled)} />
            <RestTimerToggle userId={user.id} />
            {/* v7.1.4: тумблеры пушей — на своем экране; здесь строка со статусом.
                'off' — функции нет или это компьютер (lib/pushSupport.js desktopAvailability). */}
            {push.availability && push.availability !== 'off' && (
              <MenuRow icon="bell" title="Пуш-уведомления" sub={pushRowSubtitle(push)} onClick={() => onOpenPushSettings?.()} />
            )}
            {user.emailLogin ? <EmailPinSection key={user.id} userId={user.id} /> : <>
              <LoginChangeForm userId={user.id} />
              <PinChangeForm userId={user.id} />
              <RecoverySection userId={user.id} />
            </>}
            {user.role !== 'admin' && (
              <MenuRow icon="book" title="Каталог упражнений" onClick={() => onOpenMyExercises?.()} />
            )}
            <BackupActions userId={user.id} />
            <DeleteMyData userId={user.id} />
            <DeleteAccount user={user} onDeleted={onAccountDeleted} />
          </div>
        <AppVersionLink />
      </div>
  )

  return (
    <div className="nav-stack profile-stack">
    {monthlyMonth && <MonthlySummary workouts={workouts ?? []} month={monthlyMonth} months={monthlyOptions} onMonthChange={setMonthlyMonth} celebrate={false}
      onDismiss={() => setMonthlyMonth(null)} onOpenWorkouts={() => { const key = monthKey(monthlyMonth); setMonthlyMonth(null); onMonthlyWorkouts?.(key) }} />}
    <div ref={profileSurfaceRef} className={settingsOpen ? "nav-layer nav-underlay" : "nav-layer nav-current"} inert={settingsOpen} aria-hidden={settingsOpen ? true : undefined}>
    <div className="screen profile">
      {/* шапка профиля */}
      <ProfileHeader user={user} avatarUrl={myCached?.avatar_url} onRenamed={onRenamed} />

      {loading && <CardsSkeleton cards={3} />}

      {!loading && summary.totalWorkouts === 0 && (
        <>
          <p className="muted empty">
            Здесь будет твоя сводка: рекорды и цель. Запиши первую тренировку 💪
          </p>
          {/* Достижения видны и до первой тренировки (20.10.2026): новичок видит, к чему идти. */}
          {achievementsLink}
        </>
      )}

      {!loading && summary.totalWorkouts > 0 && (
        <>
          {/* быстрые цифры — «за все время». Скользящие метрики (за месяц,
              серия) живут на Главной, здесь не дублируем (акценты разведены). */}
          <StatGrid totalWorkouts={summary.totalWorkouts} tonnage={summary.tonnage} />

          {achievementsLink}

          {/* личные цели (мульти-цели) */}
          <GoalsSection userId={user.id} goals={goals} records={records} workouts={workouts} />

          {/* личные рекорды → Прогресс */}
          <PersonalRecords records={records} onOpenProgress={onOpenProgress} />

          {/* любимое упражнение */}
          {summary.favExercise && (
            <section className="sec">
              <p className="sec-title">Чаще всего</p>
              <div className="info-row">
                <Icon name="repeat" size={22} />
                <div>
                  <div className="v">{summary.favExercise.name}</div>
                  <div className="k">{summary.favExercise.workouts} {plural(summary.favExercise.workouts, 'тренировка', 'тренировки', 'тренировок')}</div>
                </div>
              </div>
            </section>
          )}

          {/* мостик к лидерборду */}
          {place != null && (
            <section className="sec">
              <p className="sec-title">А на фоне друзей</p>
              <MenuRow icon="podium" title={`${place.n}-е место ${place.board === 'f' ? 'по ягодичному мостику' : 'по жиму'}`}
                sub="лидерборд живет в Ленте" onClick={() => onOpenFeed?.()} />
            </section>
          )}
        </>
      )}

      {/* Настройки — отдельный экран (v6.3.3): раньше это был свернутый блок в самом
          низу, и после «раскрыть» список оставался за краем — на экране висело
          «Чаще всего». Выход — на виду в Профиле, как раньше. */}
      <section className="sec settings-sec">
        {/* Проблема с отправкой — важный алерт: виден всегда, даже когда свернуто. */}
        <DeadLetterAlert userId={user.id} />

        {/* «Друзья» (15.10.2026): свой код, заявки, удалить/заблокировать. */}
        <MenuRow icon="users" title="Друзья" highlight={friendRequests > 0} badge={friendRequests > 0 ? friendRequests : null}
          onClick={() => onOpenFriends?.()} />
        {/* «Мой круг» (07.10.2026): свой круг, личный код, участники, рейтинг круга. */}
        <MenuRow icon="circle" title="Мой круг" onClick={() => onOpenCircle?.()} />
        <MemberInvites key={user.id} userId={user.id} />
        {/* «Написать разработчику» (v6.11.0; в корне Профиля с v6.12.0 — в Настройках
            его не находили): ошибка, идея, вопрос — сразу разработчику. */}
        <MenuRow icon="message" title="Написать разработчику" className="fb-entry" highlight={fbUnread > 0}
          badge={fbUnread > 0 ? 'ответ' : null} onClick={() => onOpenFeedback?.()} />
        {user.role === 'admin' && <MenuRow icon="shield" title="Админка" onClick={() => onOpenAdmin?.()} />}
        <MenuRow icon="sliders" title="Настройки" onClick={openSettings} />
        <div className="actions">
          {/* Занятость и защита от двойного тапа — в LogoutButton (РЕВЬЮ-КОДА-2026-10-02). */}
          <LogoutButton onLogout={onLogout} />
        </div>
      </section>

      <AppVersionLink />
    </div>
    </div>
    {/* Въезжает сдвигом, как вложенные экраны (fb_37f0c1a8: открывались «перескоком»). */}
    {settingsOpen && <div className="nav-layer nav-current screen-anim screen-anim--push" ref={settingsSurfaceRef}>{settingsView}</div>}
    </div>
  )
}
