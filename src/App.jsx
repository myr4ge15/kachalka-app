import { recordDiagnostic, recordFailure, setDiagnosticOwner } from './db/diagnostics.js'
import { useState, useEffect, useRef, Suspense } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { isConfigured, warmup } from './db/supabase.js'
import { enablePush } from './db/push.js'
import { stripPushParam } from './lib/pushIntent.js'
import PushAskSheet from './components/notifications/PushAskSheet.jsx'
import TgLinkSheet from './components/onboarding/TgLinkSheet.jsx'
import { startSync } from './db/sync.js'
import { countUnread } from './db/notifications.js'
import { getCachedUser } from './db/repo.js'
import { onResume } from './lib/appEvents.js'
import { myUnreadReplies } from './lib/feedbackApi.js'
import { fabState } from './lib/quickAdd.js'
import { useTabDot } from './hooks/useTabDot.js'
import { isNested } from './lib/screenNav.js'
import { useAccentSync } from './hooks/useAccentSync.js'
import { IS_BETA } from './lib/appVersion.js'
import LoginScreen from './screens/LoginScreen.jsx'
import DomainMigration from './components/app/DomainMigration.jsx'
import InviteScreen from './screens/InviteScreen.jsx'
import LoginSetupScreen from './screens/LoginSetupScreen.jsx'
import { inviteFromUrl, stripInvite } from './lib/invite.js'
import { resetFromUrl, stripReset } from './lib/recovery.js'
import { joinFromUrl, stripJoin } from './lib/friendCircles.js'
import { friendFromUrl, stripFriend } from './lib/friends.js'
import { refreshFriends } from './db/friends.js'
import ResetPinScreen from './screens/ResetPinScreen.jsx'
import { captureSource, clearPending } from './lib/joinRequest.js'
import Toast from './components/ui/Toast.jsx'
import AddFab from './components/workout/AddFab.jsx'
import { AvatarPic } from './components/ui/Avatar.jsx'
import { MyAvatarContext, useAvatarUrl } from './hooks/useAvatarUrl.js'
import ScreenSkeleton from './components/app/ScreenSkeleton.jsx'
import ErrorBoundary from './components/app/ErrorBoundary.jsx'
import { lazyScreen } from './components/app/lazyScreen.jsx'
import WhatsNewSheet from './components/onboarding/WhatsNewSheet.jsx'
import WelcomeSheet from './components/onboarding/WelcomeSheet.jsx'
import { markWelcomePending } from './lib/welcome.js'
import SyncTools from './components/app/SyncTools.jsx'
import TabIcon from './components/app/TabIcon.jsx'
import { AppMarkGlyph } from './components/app/AppMark.jsx'
import ScreenCrash from './components/app/ScreenCrash.jsx'
import { useSession } from './hooks/useSession.js'
import { usePresenceHeartbeat } from './hooks/usePresence.js'
import { wipeLocalAccount } from './db/local.js'
import { useAppNav } from './hooks/useAppNav.js'
import { useLaunchSheets } from './hooks/useLaunchSheets.js'
import { useLoginSetup } from './hooks/useLoginSetup.js'
import { useViewAllWatch } from './hooks/useViewAll.js'
import ViewAllBanner from './components/app/ViewAllBanner.jsx'

// Экраны-вкладки грузим лениво: код активной вкладки подтягивается по требованию.
// Главный выигрыш — «Прогресс» тянет тяжелый recharts, который теперь не попадает
// в стартовый бандл, а грузится отдельным чанком при открытии вкладки.
// Экраны ПРЕФЕТЧИМ в простое после входа (см. эффект ниже). Голый React.lazy для
// этого не годился: префетч грел чанк, но lazy все равно суспендился на первом
// рендере, и React 19 держал скелетон ~300 мс — задержка первого захода на каждую
// вкладку после холодного старта. lazyScreen после preload рендерит экран напрямую.
const HomeScreen = lazyScreen(() => import('./screens/HomeScreen.jsx'))
const HistoryScreen = lazyScreen(() => import('./screens/HistoryScreen.jsx'))
const ProgressScreen = lazyScreen(() => import('./screens/ProgressScreen.jsx'))
const FeedScreen = lazyScreen(() => import('./screens/FeedScreen.jsx'))
const NotificationsScreen = lazyScreen(() => import('./screens/NotificationsScreen.jsx'))
const ProfileScreen = lazyScreen(() => import('./screens/ProfileScreen.jsx'))
const AdminScreen = lazyScreen(() => import('./screens/AdminScreen.jsx'))
const FreshnessScreen = lazyScreen(() => import('./screens/FreshnessScreen.jsx'))
const MyExercisesScreen = lazyScreen(() => import('./screens/MyExercisesScreen.jsx'))
const CircleScreen = lazyScreen(() => import('./screens/CircleScreen.jsx'))
const FriendsScreen = lazyScreen(() => import('./screens/FriendsScreen.jsx'))
const AchievementsScreen = lazyScreen(() => import('./screens/AchievementsScreen.jsx'))
const AppearanceScreen = lazyScreen(() => import('./screens/AppearanceScreen.jsx'))
const BodyScreen = lazyScreen(() => import('./screens/BodyScreen.jsx'))
const PushSettingsScreen = lazyScreen(() => import('./screens/PushSettingsScreen.jsx'))
const WhatsNewScreen = lazyScreen(() => import('./screens/WhatsNewScreen.jsx'))
const FeedbackScreen = lazyScreen(() => import('./screens/FeedbackScreen.jsx'))
const MemberScreen = lazyScreen(() => import('./screens/MemberScreen.jsx'))

// «Открыто с:» обращения (fb_89880c2d): форма — в Профиле, корень стека там всегда «Профиль»; называем вкладку,
// с которой пришли в Профиль («Лента → Профиль»). Профиль открыт сразу при запуске — просто «Профиль».
function feedbackFrom(root, lastMainTab) {
  return root === 'profile' && lastMainTab
    ? { fromScreen: lastMainTab, viaScreen: 'profile' }
    : { fromScreen: root, viaScreen: null }
}

export default function App() {
  // Сессия (вход/выход/восстановление) — hooks/useSession.js.
  const { user, handleLogin, handleRenamed, handleLogout } = useSession(() => setTab('home'))
  // Навигация (вкладки, стек экранов, интенты, пуш) — hooks/useAppNav.js.
  const {
    tab, setTab, routeAnim, contentRef, screenRef, edgeSwipeOn, setInnerNav,
    memberId, progressExId, setProgressExId, openNewWorkout, setOpenNewWorkout,
    workoutLink, setWorkoutLink, progressView, setProgressView, openWorkoutFromProgress, returnToProgress,
    calendarIntent, setCalendarIntent, feedFlashId, feedThread, dismissFeedThread, feedbackFocus, openFeedback, backFromFeedback, lastMainTab,
    focusRhythm, setFocusRhythm, openSettings, setOpenSettings,
    goTab, openNotif, backFromNotif, openProgressFor, openCalendarAt, openMember, backFromMember,
    backToRhythm, backToSettings, backToParent, startNewWorkout, openFeedWorkout,
  } = useAppNav(user)
  const owner = user?.id
  useEffect(() => {
    setDiagnosticOwner(owner)
    if (!owner) return
    const onError = (event) => recordFailure('runtime.error', event.error, owner)
    const onReject = (event) => recordFailure('runtime.rejection', event.reason, owner)
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onReject)
    return () => {
      setDiagnosticOwner(null)
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onReject)
    }
  }, [owner])
  useEffect(() => { recordDiagnostic('screen.' + tab, { owner }) }, [owner, tab])
  // Ссылка-приглашение (v6.8.0): токен из #invite=… живет только в памяти —
  // из адреса стираем сразу (эффект ниже), чтобы он не остался в истории и закладках.
  // Пока токен есть, вместо входа показываем регистрацию.
  const [inviteToken, setInviteToken] = useState(() => inviteFromUrl(window.location.href))
  // Ссылка «новый PIN» от бота (П1, v6.18.0): #reset=… — так же, только в памяти.
  const [resetToken, setResetToken] = useState(() => resetFromUrl(window.location.href))
  // Личный код круга из ссылки #join=… («Мой круг», 07.10.2026): без учетки — регистрация
  // по коду, с учеткой — экран «Мой круг» с превью и «Вступить».
  const [joinCode, setJoinCode] = useState(() => joinFromUrl(window.location.href))
  // Код дружбы из ссылки #friend=… («Друзья», 15.10.2026): без учетки — регистрация, с учеткой —
  // экран «Друзья» с превью и «Принять». Так же только в памяти.
  const [friendCode, setFriendCode] = useState(() => friendFromUrl(window.location.href))
  // Параметр `push` из адреса убираем сразу: иначе F5 снова открыл бы тренировку.
  useEffect(() => {
    const clean = stripPushParam(window.location.href)
    if (clean) window.history.replaceState(window.history.state, '', clean)
    const noInvite = stripInvite(window.location.href)
    if (noInvite) window.history.replaceState(window.history.state, '', noInvite)
    const noReset = stripReset(window.location.href)
    if (noReset) window.history.replaceState(window.history.state, '', noReset)
    const noJoin = stripJoin(window.location.href)
    if (noJoin) window.history.replaceState(window.history.state, '', noJoin)
    const noFriend = stripFriend(window.location.href)
    if (noFriend) window.history.replaceState(window.history.state, '', noFriend)
    // Метка источника ?src= (v6.15.3): запомнить для заявки и убрать из адреса.
    const noSrc = captureSource(window.location.href)
    if (noSrc) window.history.replaceState(window.history.state, '', noSrc)
    // Ссылку открыли во вкладке, где приложение уже загружено: меняется только
    // фрагмент, страница не перезагружается — подхватываем токен здесь.
    const onHash = () => {
      const fr = friendFromUrl(window.location.href)
      if (fr) {
        setFriendCode(fr)
        const clean = stripFriend(window.location.href)
        if (clean) window.history.replaceState(window.history.state, '', clean)
        return
      }
      const j = joinFromUrl(window.location.href)
      if (j) {
        setJoinCode(j)
        const clean = stripJoin(window.location.href)
        if (clean) window.history.replaceState(window.history.state, '', clean)
        return
      }
      const r = resetFromUrl(window.location.href)
      if (r) {
        setResetToken(r)
        const clean = stripReset(window.location.href)
        if (clean) window.history.replaceState(window.history.state, '', clean)
        return
      }
      const t = inviteFromUrl(window.location.href)
      if (!t) return
      setInviteToken(t)
      const clean = stripInvite(window.location.href)
      if (clean) window.history.replaceState(window.history.state, '', clean)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  // Хаб «Тренировки» ушел в свой под-вид (композер/деталь/шаблоны или режим
  // выбора для экспорта) — тогда FAB прячем: он там либо не нужен, либо налезает
  // на нижнюю панель («Сохранить» / бар экспорта). Хаб сообщает об этом сам.
  const [historyBusy, setHistoryBusy] = useState(false)
  const [badgeTarget, setBadgeTarget] = useState(null)
  function openBadge(id = null) {
    setBadgeTarget(id)
    goTab('achievements')
  }
  const [monthlyBusy, setMonthlyBusy] = useState(false)
  // Список шаблонов (19.10.2026): «+» там рабочая, но спокойная, как на вложенных экранах.
  const [historyCalm, setHistoryCalm] = useState(false)
  // Открыт композер новой тренировки (fb_9b86c8f0): «Тренировки» не подсвечены, точки меню нет, «+» — акцентом.
  const [composingNew, setComposingNew] = useState(false)
  // fb_f3c1f386: «+» активен уже по намерению — иначе кадр «вкладка Тренировки» без композера
  // уводил точку от прежней вкладки к «Тренировкам», и она гасла на полпути под «+».
  const newActive = tab === 'history' && (composingNew || openNewWorkout)

  // «Добро пожаловать», «Что нового» и вопрос про уведомления — hooks/useLaunchSheets.js.
  const { welcome, closeWelcome, whatsNew, closeWhatsNew, tgAsk, closeTgAsk, pushAsk, closePushAsk } = useLaunchSheets(user, historyBusy || monthlyBusy)
  // «Придумай логин» (П4, v6.17.0): у старых учеток логина нет — обязательный шаг онлайн.
  const loginSetup = useLoginSetup(user)
  // «Видеть всех» (27.10.2026): режим админа идет — плашка под шапкой, конец срока — чистка кэшей.
  const viewAll = useViewAllWatch(user)
  // Строка новой версии (UpdatePrompt, вне App) не показывается посреди записи
  // тренировки — сообщаем ей через атрибут на <html> (CSS прячет).
  useEffect(() => {
    const root = document.documentElement
    if (historyBusy) root.dataset.composer = '1'
    else delete root.dataset.composer
  }, [historyBusy])

  // Счетчик непрочитанных рекордов-уведомлений (для бейджа на колокольчике).
  // Живо пересчитывается при изменении своих тренировок, ленты и метки просмотра.
  const unread = useLiveQuery(
    () => (user?.id ? countUnread(user.id) : 0),
    [user?.id],
    0
  )

  // Свой аватар для шапки — из кэша пользователей (пополняется pull'ом login_users
  // и мгновенно после загрузки своего аватара в ЛК). Нет картинки → инициал.
  const myCached = useLiveQuery(
    () => (user?.id ? getCachedUser(user.id) : null),
    [user?.id]
  )

  const myAvatarSource = myCached?.id === user?.id ? myCached?.avatar_url : null
  const myAvatarUrl = useAvatarUrl(myAvatarSource)

  // Имя сменили извне (админка/другое устройство) — pull обновил кэш login_users
  // (getCachedUser), но локальная сессия (localStorage) держит старое имя, из-за
  // чего профиль и шапка отстают от лидерборда. Сверяем и подтягиваем из кэша.
  useEffect(() => {
    const fresh = myCached?.name
    if (fresh && user?.id && fresh !== user.name) handleRenamed(fresh)
  }, [myCached?.name, user?.id, user?.name, handleRenamed])

  // Будим базу заранее, как только приложение открылось
  useEffect(() => { warmup() }, [])

  // Фоновая синхронизация очереди и подтяжка свежих данных, пока есть вход.
  useEffect(() => {
    if (!user?.id) return
    return startSync(() => user.id)
  }, [user?.id])

  // Префетч экранов остальных вкладок в простое после входа: активная вкладка уже
  // грузится, а прочие подтягиваем заранее, чтобы их открытие было мгновенным и не
  // мелькал Suspense-скелетон. Повторный preload — no-op (общий промис).
  // Ошибки глотаем: префетч — оптимизация, не критичен.
  // Вошедший открыл ссылку #join=… — сразу «Мой круг» с превью кода.
  useEffect(() => {
    if (user?.id && joinCode) goTab('circle')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, joinCode])
  // То же для #friend=… — экран «Друзья».
  useEffect(() => {
    if (user?.id && friendCode) goTab('friends')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, friendCode])

  useEffect(() => {
    if (!user?.id) return
    const screens = [HomeScreen, HistoryScreen, FeedScreen, ProgressScreen, FreshnessScreen,
      NotificationsScreen, ProfileScreen, MyExercisesScreen, AchievementsScreen, AppearanceScreen, BodyScreen, PushSettingsScreen,
      MemberScreen, FeedbackScreen, CircleScreen, FriendsScreen]
    if (user.role === 'admin') screens.push(AdminScreen)
    const prefetch = () => { for (const s of screens) s.preload().catch(() => {}) }
    const ric = window.requestIdleCallback
    if (ric) {
      const id = ric(prefetch, { timeout: 3000 })
      return () => window.cancelIdleCallback?.(id)
    }
    const id = setTimeout(prefetch, 800)
    return () => clearTimeout(id)
  }, [user?.id, user?.role])

  // Нижнее меню: переезжающая точка активной вкладки (hooks/useTabDot.js).
  const navRef = useRef(null)
  useTabDot(navRef, newActive ? 'new' : tab)
  // Акцент учетки с других устройств (v6.2.0): применить и запомнить для сплэша.
  useAccentSync(user?.id ?? null)
  // «Я в приложении» для точки «в сети» у друзей (v8.6.0, db/presence.js).
  usePresenceHeartbeat(user?.id ?? null)
  // Ответы разработчика для «Уведомлений» (v6.12.0): проверяем при входе и при
  // возврате в приложение — myUnreadReplies заодно кладет их в локальный кэш.
  // Тихо: нет сети или сессии — просто без обновления.
  useEffect(() => {
    if (!user?.id) return undefined
    const uid = user.id
    // «Друзья» (15.10.2026): снимок списка — для кнопки в профиле участника и счетчика заявок.
    const check = () => { if (navigator.onLine !== false) { myUnreadReplies(uid); refreshFriends(uid) } }
    // v8.9.4: на iPhone сразу после возврата сеть часто еще спит — запрос тихо не проходил, и
    // колокольчик не видел свежий ответ (казалось, что пуш «прочитал» его). Повтор через 2 и 6 с.
    let timers = []
    const burst = () => {
      timers.forEach(clearTimeout)
      check()
      timers = [2000, 6000].map((ms) => setTimeout(check, ms))
    }
    burst()
    const off = onResume(burst)
    return () => { timers.forEach(clearTimeout); off() }
  }, [user?.id])
  if (!isConfigured) {
    return (
      <div className="screen center">
        <div className="card warn">
          <h2>Нужна настройка</h2>
          <p>
            Не заданы ключи Supabase. Скопируй <code>.env.example</code> в{' '}
            <code>.env</code>, подставь <code>VITE_SUPABASE_URL</code> и{' '}
            <code>VITE_SUPABASE_KEY</code>, перезапусти <code>npm run dev</code>.
          </p>
        </div>
      </div>
    )
  }

  if (resetToken) {
    return (
      <ResetPinScreen
        token={resetToken}
        signedInAs={user ? (user.name || 'без имени') : null}
        onDone={async (u) => { await handleLogin(u); setResetToken(null) }}
        onCancel={() => setResetToken(null)}
        onSignOut={handleLogout}
      />
    )
  }

  if (inviteToken) {
    return (
      <InviteScreen
        token={inviteToken}
        signedInAs={user ? (user.name || 'без имени') : null}
        onRegistered={async (u) => { clearPending(); markWelcomePending(u?.id); await handleLogin(u); setInviteToken(null) }}
        onCancel={() => setInviteToken(null)}
        onSignOut={handleLogout}
      />
    )
  }

  if (!user && friendCode) {
    return (
      <InviteScreen
        friend={friendCode}
        onRegistered={async (u) => { clearPending(); markWelcomePending(u?.id); await handleLogin(u); setFriendCode(null) }}
        onCancel={() => setFriendCode(null)}
        onSignOut={handleLogout}
      />
    )
  }

  if (!user && joinCode) {
    return (
      <InviteScreen
        code={joinCode}
        onRegistered={async (u) => { clearPending(); markWelcomePending(u?.id); await handleLogin(u); setJoinCode(null) }}
        onCancel={() => setJoinCode(null)}
        onSignOut={handleLogout}
      />
    )
  }

  if (!user) {
    return <LoginScreen onLogin={handleLogin} onInvite={setInviteToken} />
  }

  // Посреди записи тренировки не перебиваем — дождемся выхода из композера.
  if (loginSetup.needed && !historyBusy) {
    return <LoginSetupScreen user={user} onDone={loginSetup.done} onLogout={handleLogout} />
  }

  return (
    <div className="app">
      <header className="topbar">
        <button
          className={'topbar-user' + (tab === 'profile' ? ' active' : '')}
          onClick={() => goTab('profile')}
          aria-label="Открыть профиль"
        >
          <AvatarPic name={user.name} url={myAvatarUrl} className="avatar-sm" />
          <span className="topbar-name">{user.name}</span>
        </button>
        {IS_BETA && <span className="beta-badge">БЕТА</span>}
        <SyncTools unread={unread} onOpenNotif={openNotif} userId={user.id} onOpenProfile={() => goTab('profile')} />
      </header>
      {viewAll && <ViewAllBanner userId={user.id} until={viewAll.until} />}

      <main className="content" ref={contentRef}>
        <DomainMigration key={`migration-${user.id}`} userId={user.id} />
        <div className="nav-stack" key={user.id}>
          {routeAnim.stack.map((route, index) => (
            <div key={route} data-route={route}
              className={route === tab ? 'nav-layer nav-current screen-anim screen-anim--' + routeAnim.kind : index === routeAnim.stack.length - 2 ? 'nav-layer nav-underlay' : 'nav-layer nav-hidden'}
              ref={route === tab ? screenRef : undefined}
              inert={route !== tab} aria-hidden={route !== tab ? true : undefined}>
              <Suspense fallback={<ScreenSkeleton />}>
            <ErrorBoundary fallback={(err, reset) => <ScreenCrash error={err} onRetry={reset} />}>
              {route === 'home' && (
                <HomeScreen
                  user={user}
                  onNavigate={goTab}
                  onNewWorkout={startNewWorkout}
                  onOpenProgress={openProgressFor}
                  onBrowseProgress={returnToProgress}
                  onOpenCalendar={openCalendarAt}
                  onOpenBadge={openBadge}
                  onMonthlyWorkouts={(month) => openCalendarAt({ month })}
                  monthlyAutoBlocked={Boolean(welcome || whatsNew || tgAsk || pushAsk)}
                  onMonthlyBusyChange={setMonthlyBusy}
                  focusRhythm={focusRhythm}
                  onFocusRhythmConsumed={() => setFocusRhythm(false)}
                />
              )}
              {route === 'history' && (
                <HistoryScreen
                  user={user}
                  initialLink={workoutLink?.userId === user.id ? workoutLink : null}
                  onLinkConsumed={() => setWorkoutLink(null)}
                  onBackToProgress={returnToProgress}
                  openNew={openNewWorkout}
                  onOpenNewConsumed={() => setOpenNewWorkout(false)}
                  openCalendar={calendarIntent}
                  onOpenCalendarConsumed={() => setCalendarIntent(false)}
                  onReturn={backToRhythm}
                  onOpenBadge={openBadge}
                  onBusyChange={setHistoryBusy}
                  onNewChange={setComposingNew}
                  onCalmChange={setHistoryCalm}
                  onOpenProgress={openProgressFor}
                  contentRef={contentRef}
                  edgeSwipeOn={edgeSwipeOn && route === tab}
                />

              )}
              {route === 'feed' && (
                <MyAvatarContext value={{ source: myAvatarSource, image: myAvatarUrl }}>
                  <FeedScreen user={user} onOpenMember={openMember} flashId={feedFlashId} thread={feedThread} onDismissThread={dismissFeedThread} onOpenCircle={() => goTab('circle')} onOpenFriends={() => goTab('friends')} />
                </MyAvatarContext>
              )}
              {route === 'member' && memberId && (
                <MemberScreen user={user} memberId={memberId} onBack={backFromMember} onOpenMember={openMember} />
              )}
              {route === 'progress' && (
                <ProgressScreen
                  user={user}
                  initialExerciseId={progressExId}
                  initialView={progressView}
                  onBack={backToParent}
                  onOpenWorkout={openWorkoutFromProgress}
                  onConsumed={() => { setProgressExId(null); setProgressView(null) }}
                  onOpenGoals={() => goTab('profile')}
                />
              )}
              {route === 'notif' && (
                <NotificationsScreen user={user} onBack={backFromNotif}
                  onOpenFeedback={openFeedback} onOpenWorkout={openFeedWorkout} />
              )}
              {route === 'profile' && (
                <ProfileScreen
                  user={user}
                  avatarUrl={myAvatarUrl}
                  onLogout={handleLogout}
                  onAccountDeleted={async () => { const id = user.id; await handleLogout(); await wipeLocalAccount(id) }}
                  onOpenProgress={openProgressFor}
                  onOpenFeed={() => goTab('feed')}
                  onMonthlyWorkouts={(month) => openCalendarAt({ month })}
                  onMonthlyBusyChange={setMonthlyBusy}
                  onRenamed={handleRenamed}
                  onOpenAdmin={() => goTab('admin')}
                  onOpenMyExercises={() => goTab('myex')}
                  onOpenCircle={() => goTab('circle')}
                  onOpenFriends={() => goTab('friends')}
                  onOpenAchievements={() => openBadge()}
                  onOpenBody={() => goTab('body')}
                  onOpenAppearance={() => goTab('appearance')}
                  onOpenPushSettings={() => goTab('pushset')}
                  onOpenWhatsNew={() => goTab('whatsnew')}
                  onOpenFeedback={() => openFeedback(null)}
                  contentRef={contentRef}
                  edgeSwipeOn={edgeSwipeOn && route === tab}
                  active={route === tab}
                  startInSettings={openSettings}
                  onStartInSettingsConsumed={() => setOpenSettings(false)}
                />
              )}
              {route === 'admin' && user.role === 'admin' && (
                <AdminScreen user={user} onBack={() => goTab('profile')} contentRef={contentRef}
                  edgeSwipeOn={edgeSwipeOn && route === tab} onInnerNav={setInnerNav} />
              )}
              {route === 'freshness' && (
                <FreshnessScreen user={user} onBack={() => goTab('home')} />
              )}
              {route === 'circle' && (
                <CircleScreen user={user} onBack={backToParent} onOpenMember={openMember}
                  joinCode={joinCode} onJoinCodeConsumed={() => setJoinCode(null)} />
              )}
              {route === 'friends' && (
                <FriendsScreen user={user} onBack={backToParent} onOpenMember={openMember}
                  friendCode={friendCode} onFriendCodeConsumed={() => setFriendCode(null)} />
              )}
              {route === 'myex' && (
                <MyExercisesScreen user={user} onBack={backToSettings} contentRef={contentRef}
                  edgeSwipeOn={edgeSwipeOn && route === tab} onInnerNav={setInnerNav} />
              )}
              {route === 'achievements' && (
                <AchievementsScreen user={user} onBack={backToParent} targetId={badgeTarget} />
              )}
              {route === 'whatsnew' && (
                <WhatsNewScreen onBack={backToSettings} />
              )}
              {route === 'body' && (
                <BodyScreen user={user} onBack={backToParent} contentRef={contentRef}
                  edgeSwipeOn={edgeSwipeOn && route === tab} onInnerNav={setInnerNav} />
              )}
              {route === 'appearance' && (
                <AppearanceScreen user={user} onBack={backToSettings} />
              )}
              {route === 'pushset' && (
                <PushSettingsScreen user={user} onBack={backToSettings} />
              )}
              {route === 'feedback' && (
                <FeedbackScreen user={user} focusId={feedbackFocus} onBack={backFromFeedback}
                  {...feedbackFrom(routeAnim.stack.find((t) => !isNested(t)) ?? null, lastMainTab)} />
              )}
            </ErrorBoundary>
              </Suspense>
            </div>
          ))}
        </div>
      </main>

      <nav className="tabbar" ref={navRef} aria-label="Разделы">
        {/* Общая точка активной вкладки — переезжает (hooks/useTabDot.js). */}
        <span className="tab-dot" aria-hidden="true" />
        {/* Бренд-шапка сайдбара: видна только на десктопе (≥900px), где .tabbar
            превращается в левую колонку. На мобиле скрыта (display:none). Кликабельна
            — ведет на Главную. */}
        <button
          className="side-brand"
          onClick={() => goTab('home')}
          aria-label="На главную"
        >
          <span className="side-logo" aria-hidden="true">
            <AppMarkGlyph width="24" height="15" />
          </span>
          <span className="side-brand-txt">kachalka-app</span>
          {IS_BETA && <span className="beta-badge">БЕТА</span>}
        </button>
        {/* Десктоп (≥900px, v6.2.3): явная «+ Новая тренировка» — круглой «+» меню там
            нет. На мобиле скрыта. Пока открыт композер/экспорт — неактивна, как «+». */}
        <button
          className="side-new"
          onClick={startNewWorkout}
          disabled={fabState({ busy: historyBusy }) === 'sunk'}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
            strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          Новая тренировка
        </button>
        <button
          className={['home', 'progress'].includes(tab) ? 'tab active' : 'tab'}
          aria-current={['home', 'progress'].includes(tab) ? 'page' : undefined}
          onClick={() => goTab('home')}
        >
          <TabIcon name="home" />
          <span>Главная</span>
        </button>
        <button
          className={tab === 'history' && !newActive ? 'tab active' : 'tab'}
          aria-current={tab === 'history' && !newActive ? 'page' : undefined}
          onClick={() => goTab('history')}
        >
          <TabIcon name="history" />
          <span>Тренировки</span>
        </button>
        {/* «+» по центру меню (редизайн v6): запись тренировки в один тап. Есть
            ВСЕГДА (v6.0.4, в т.ч. на вложенных роутах); когда хаб занят (композер /
            экспорт) — утоплен и неактивен, см. lib/quickAdd.js fabState. */}
        <AddFab onClick={startNewWorkout} sunk={fabState({ busy: historyBusy }) === 'sunk'} active={newActive}
          calm={fabState({ busy: historyBusy, calm: tab === 'home' || isNested(tab) || historyCalm }) === 'calm'} />
        <button
          className={tab === 'feed' || tab === 'member' ? 'tab active' : 'tab'}
          aria-current={tab === 'feed' || tab === 'member' ? 'page' : undefined}
          onClick={() => goTab('feed')}
        >
          <TabIcon name="feed" />
          <span>Лента</span>
        </button>
        <button
          className={'tab tab-profile' + (tab === 'profile' ? ' active' : '')}
          aria-current={tab === 'profile' ? 'page' : undefined}
          onClick={() => goTab('profile')}
        >
          <TabIcon name="profile" />
          <span>Профиль</span>
        </button>

        {/* Профиль в сайдбаре: виден только на десктопе (≥900px), уезжает вниз
            колонки (.side-foot margin-top:auto). На мобиле скрыт — там в профиль
            ведет кнопка-имя в шапке. */}
        <div className="side-foot">
          {/* Статус синка + колокольчик уведомлений на десктопе живут здесь
              (шапка на десктопе скрыта). На мобиле этот блок скрыт — они в шапке. */}
          <div className="side-tools">
            <SyncTools unread={unread} onOpenNotif={openNotif} userId={user.id} onOpenProfile={() => goTab('profile')} />
          </div>
          <button
            className={'side-profile' + (tab === 'profile' ? ' active' : '')}
            onClick={() => goTab('profile')}
            aria-label="Открыть профиль"
          >
            <AvatarPic name={user.name} url={myAvatarUrl} className="avatar-sm" />
            <span className="side-profile-name">{user.name}</span>
          </button>
        </div>
      </nav>

      <Toast />
      {/* «Что нового» — не поверх записи тренировки: дождемся выхода из композера. */}
      {/* Новичку — сначала приветствие (v6.15.0); «Что нового» ему и так не показываем. */}
      {welcome && !historyBusy && (
        <WelcomeSheet onClose={closeWelcome} onStart={() => { closeWelcome(); startNewWorkout() }} />
      )}
      {whatsNew && !welcome && !historyBusy && (
        <WhatsNewSheet
          release={whatsNew}
          onDone={closeWhatsNew}
          onOpenAll={() => { closeWhatsNew(); goTab('whatsnew') }}
        />
      )}
      {/* «Привяжи Telegram» (v7.5.0) — после «Что нового», раньше вопроса про пуши. */}
      {tgAsk && !welcome && !whatsNew && !historyBusy && (
        <TgLinkSheet kind={tgAsk} userId={user.id} onClose={closeTgAsk} />
      )}
      {pushAsk && !tgAsk && !welcome && !whatsNew && !historyBusy && (
        <PushAskSheet onEnable={() => enablePush(user.id)} onClose={closePushAsk} />
      )}
    </div>
  )
}
