// @vitest-environment jsdom
// Навигация App (v6.14.1): вкладки, вложенные экраны и их «назад», одноразовые
// интенты экранов (новая тренировка, календарь, прогресс упражнения, возврат к
// Настройкам/Ритму), профиль участника, пуш при холодном старте. Записан ДО выноса
// навигации из App.jsx в хук и проверяет, что перенос ничего не поменял.
//
// Экраны — заглушки: показывают себя (data-testid) и отдают пропсы в реестр `seen`,
// тест зовет их колбэки так же, как это сделал бы настоящий экран.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const seen = {}
vi.mock('./components/app/lazyScreen.jsx', () => ({
  lazyScreen: (factory) => {
    let Loaded = null
    const p = factory().then((m) => { Loaded = m.default })
    function Screen(props) {
      if (!Loaded) throw p
      return <Loaded {...props} />
    }
    Screen.preload = () => p
    return Screen
  },
}))
function stub(name) {
  return {
    default: (props) => {
      seen[name] = props
      return <div data-testid={`screen-${name}`} />
    },
  }
}
vi.mock('./screens/HomeScreen.jsx', () => stub('home'))
vi.mock('./screens/HistoryScreen.jsx', () => stub('history'))
vi.mock('./screens/ProgressScreen.jsx', () => stub('progress'))
vi.mock('./screens/FeedScreen.jsx', () => stub('feed'))
vi.mock('./screens/NotificationsScreen.jsx', () => stub('notif'))
vi.mock('./screens/ProfileScreen.jsx', () => stub('profile'))
vi.mock('./screens/AdminScreen.jsx', () => stub('admin'))
vi.mock('./screens/FreshnessScreen.jsx', () => stub('freshness'))
vi.mock('./screens/MyExercisesScreen.jsx', () => stub('myex'))
vi.mock('./screens/AchievementsScreen.jsx', () => stub('achievements'))
vi.mock('./screens/AppearanceScreen.jsx', () => stub('appearance'))
vi.mock('./screens/BodyScreen.jsx', () => stub('body'))
vi.mock('./screens/PushSettingsScreen.jsx', () => stub('pushset'))
vi.mock('./screens/WhatsNewScreen.jsx', () => stub('whatsnew'))
vi.mock('./screens/FeedbackScreen.jsx', () => stub('feedback'))
vi.mock('./screens/MemberScreen.jsx', () => stub('member'))
vi.mock('./screens/CircleScreen.jsx', () => stub('circle'))
vi.mock('./screens/FriendsScreen.jsx', () => stub('friends'))
vi.mock('./db/friends.js', () => ({ refreshFriends: vi.fn(), getFriends: vi.fn(async () => null) }))
vi.mock('./screens/LoginScreen.jsx', () => stub('login'))
vi.mock('./screens/InviteScreen.jsx', () => stub('invite'))
vi.mock('./screens/ResetPinScreen.jsx', () => stub('reset'))
vi.mock('./screens/LoginSetupScreen.jsx', () => stub('loginsetup'))
const loginSetupState = vi.hoisted(() => ({ needed: false }))
vi.mock('./hooks/useLoginSetup.js', () => ({ useLoginSetup: () => ({ needed: loginSetupState.needed, done: vi.fn() }) }))

let mockUser = { id: 'me', name: 'Саня', role: 'admin' }
const session = vi.hoisted(() => ({ handleLogin: vi.fn(async () => {}), handleLogout: vi.fn(async () => {}) }))
vi.mock('./hooks/useSession.js', () => ({
  SESSION_KEY: 'gym_app_user',
  useSession: () => ({ user: mockUser, handleLogin: session.handleLogin, handleRenamed: vi.fn(), handleLogout: session.handleLogout }),
}))
const launch = vi.hoisted(() => ({ welcome: false, whatsNew: null, pushAsk: false }))
const closers = vi.hoisted(() => ({ closeWelcome: vi.fn(), closeWhatsNew: vi.fn(), closePushAsk: vi.fn() }))
vi.mock('./hooks/useLaunchSheets.js', () => ({ useLaunchSheets: () => ({ ...launch, ...closers }) }))
vi.mock('./components/onboarding/WelcomeSheet.jsx', () => ({
  default: ({ onStart }) => <button onClick={onStart}>Записать первую тренировку</button>,
}))
vi.mock('./lib/joinRequest.js', async (orig) => ({ ...(await orig()), clearPending: vi.fn() }))
vi.mock('./lib/welcome.js', async (orig) => ({ ...(await orig()), markWelcomePending: vi.fn() }))
vi.mock('./db/local.js', async (orig) => ({ ...(await orig()), wipeLocalAccount: vi.fn(async () => {}) }))
vi.mock('./hooks/useAccentSync.js', () => ({ useAccentSync: () => {} }))
vi.mock('dexie-react-hooks', () => ({ useLiveQuery: (_f, _d, fallback) => fallback }))
vi.mock('./db/supabase.js', () => ({ isConfigured: true, warmup: vi.fn() }))
vi.mock('./db/sync.js', () => ({
  startSync: vi.fn(() => () => {}),
  useSyncStatus: () => ({ online: true, syncing: false, pending: 0, dead: 0, netError: false }),
}))
vi.mock('./db/notifications.js', () => ({ countUnread: vi.fn(async () => 0) }))
vi.mock('./db/repo.js', () => ({ getCachedUser: vi.fn(async () => null) }))
vi.mock('./db/push.js', () => ({ enablePush: vi.fn() }))
vi.mock('./lib/feedbackApi.js', () => ({ myUnreadReplies: vi.fn() }))
vi.mock('./lib/appEvents.js', () => ({ emitReselect: vi.fn(), onResume: () => () => {} }))

import App from './App.jsx'
import { emitReselect } from './lib/appEvents.js'
import { clearPending } from './lib/joinRequest.js'
import { markWelcomePending } from './lib/welcome.js'
import { wipeLocalAccount } from './db/local.js'
import { enablePush } from './db/push.js'

const REACTION = 'reaction-11111111-2222-4333-8444-555555555555-u2'

async function boot() {
  render(<App />)
  await screen.findAllByTestId(/^screen-/)
}
const current = () => document.querySelector('.nav-current [data-testid^="screen-"]')?.dataset.testid.slice(7)
const tab = (name) => fireEvent.click(within(document.querySelector('.tabbar')).getByText(name).closest('button'))
async function settle() { await act(async () => { await Promise.resolve() }) }

beforeEach(() => {
  for (const k of Object.keys(seen)) delete seen[k]
  sessionStorage.clear()
  mockUser = { id: 'me', name: 'Саня', role: 'admin' }
  Object.assign(launch, { welcome: false, whatsNew: null, pushAsk: false })
  window.history.replaceState(null, '', '/kachalka-app/')
  Element.prototype.scrollTo = vi.fn()
})
afterEach(() => vi.clearAllMocks())

describe('App: вкладки', () => {
  it('по умолчанию — Главная; вкладки переключают экран и запоминаются', async () => {
    await boot()
    expect(current()).toBe('home')
    tab('Лента'); await settle()
    expect(current()).toBe('feed')
    expect(sessionStorage.getItem('gym_app_tab')).toBe('feed')
    tab('Профиль'); await settle()
    expect(current()).toBe('profile')
    tab('Главная'); await settle()
    act(() => seen.home.onBrowseProgress({ exerciseId: 'bench', tonnage: true, weekly: true })); await settle()
    expect(seen.progress.initialView.tonnage).toBe(true)
    act(() => seen.progress.onBack()); await settle()
    expect(current()).toBe('home')
  })

  it('сохраненная вкладка переживает перезапуск; «member» и старая «workout» — нет', async () => {
    sessionStorage.setItem('gym_app_tab', 'progress')
    const { unmount } = render(<App />)
    await screen.findByTestId('screen-progress')
    unmount()
    sessionStorage.setItem('gym_app_tab', 'member')
    const r2 = render(<App />)
    await screen.findByTestId('screen-feed')
    r2.unmount()
    sessionStorage.setItem('gym_app_tab', 'workout')
    render(<App />)
    await screen.findByTestId('screen-home')
  })

  it('повторный тап по активной вкладке — наверх и сигнал «обнови меня», экран тот же', async () => {
    await boot()
    tab('Главная'); await settle()
    expect(current()).toBe('home')
    expect(emitReselect).toHaveBeenCalledWith('home')
  })
})

describe('App: вложенные экраны и «назад»', () => {
  it('колокольчик → уведомления → «назад» туда, откуда пришли', async () => {
    await boot()
    tab('Лента'); await settle()
    fireEvent.click(screen.getAllByRole('button', { name: /Уведомления/ })[0]); await settle()
    expect(current()).toBe('notif')
    act(() => seen.notif.onBack()); await settle()
    expect(current()).toBe('feed')
  })

  it('уведомление с ответом разработчика → экран обращений с фокусом', async () => {
    await boot()
    fireEvent.click(screen.getAllByRole('button', { name: /Уведомления/ })[0]); await settle()
    act(() => seen.notif.onOpenFeedback('fb1')); await settle()
    expect(current()).toBe('feedback')
    expect(seen.feedback.focusId).toBe('fb1')
  })

  // fb_536826f3 + fb_bb404b7e (16.10): из «Уведомлений» «назад» — в них же; фокус разовый.
  it('обращение из уведомления: «назад» в «Уведомления», потом из Профиля — без старого фокуса', async () => {
    await boot()
    fireEvent.click(screen.getAllByRole('button', { name: /Уведомления/ })[0]); await settle()
    act(() => seen.notif.onOpenFeedback('fb1')); await settle()
    act(() => seen.feedback.onBack()); await settle()
    expect(current()).toBe('notif')
    act(() => seen.notif.onOpenFeedback('fb2')); await settle()
    expect(seen.feedback.focusId).toBe('fb2')
    act(() => seen.feedback.onBack()); await settle()
    fireEvent.click(screen.getAllByRole('button', { name: 'Открыть профиль' })[0]); await settle()
    act(() => seen.profile.onOpenFeedback()); await settle()
    expect(current()).toBe('feedback')
    expect(seen.feedback.focusId).toBe(null)
    act(() => seen.feedback.onBack()); await settle()
    expect(current()).toBe('profile')
  })

  // fb_89880c2d (20.10): форма живет в Профиле — «открыто с:» называет вкладку, откуда пришли в Профиль.
  it('Лента → Профиль → обращение: источник — Лента через Профиль', async () => {
    await boot()
    tab('Лента'); await settle()
    fireEvent.click(screen.getAllByRole('button', { name: 'Открыть профиль' })[0]); await settle()
    act(() => seen.profile.onOpenFeedback()); await settle()
    expect(current()).toBe('feedback')
    expect(seen.feedback.fromScreen).toBe('feed')
    expect(seen.feedback.viaScreen).toBe('profile')
  })

  it('Профиль → Админка/Достижения → назад в Профиль', async () => {
    await boot()
    fireEvent.click(screen.getAllByRole('button', { name: 'Открыть профиль' })[0]); await settle()
    expect(current()).toBe('profile')
    act(() => seen.profile.onOpenAdmin()); await settle()
    expect(current()).toBe('admin')
    act(() => seen.admin.onBack()); await settle()
    expect(current()).toBe('profile')
    act(() => seen.profile.onOpenAchievements()); await settle()
    act(() => seen.achievements.onBack()); await settle()
    expect(current()).toBe('profile')
  })

  it('«Мой круг» и «Друзья»: «назад» туда, откуда открыли — Профиль или Лента (fb_06921ee4)', async () => {
    await boot()
    fireEvent.click(screen.getAllByRole('button', { name: 'Открыть профиль' })[0]); await settle()
    act(() => seen.profile.onOpenCircle()); await settle()
    expect(current()).toBe('circle')
    act(() => seen.circle.onBack()); await settle()
    expect(current()).toBe('profile')
    tab('Лента'); await settle()
    act(() => seen.feed.onOpenCircle()); await settle()
    expect(current()).toBe('circle')
    act(() => seen.circle.onBack()); await settle()
    expect(current()).toBe('feed')
    act(() => seen.feed.onOpenFriends()); await settle()
    expect(current()).toBe('friends')
    act(() => seen.friends.onBack()); await settle()
    expect(current()).toBe('feed')
  })

  it('«Друзья»: из Профиля — назад в Профиль; профиль друга из списка', async () => {
    await boot()
    fireEvent.click(screen.getAllByRole('button', { name: 'Открыть профиль' })[0]); await settle()
    act(() => seen.profile.onOpenFriends()); await settle()
    expect(current()).toBe('friends')
    act(() => seen.friends.onBack()); await settle()
    expect(current()).toBe('profile')
    // Профиль друга из списка — «назад» возвращает в «Друзей», а не в Ленту (v8.9.2).
    act(() => seen.profile.onOpenFriends()); await settle()
    act(() => seen.friends.onOpenMember('f1')); await settle()
    expect(current()).toBe('member')
    act(() => seen.member.onBack()); await settle()
    expect(current()).toBe('friends')
  })

  it('ссылка #friend=… у вошедшего — сразу «Друзья» с кодом, код стерт из адреса', async () => {
    window.history.replaceState(null, '', '/kachalka-app/#friend=7F3Q9XWD')
    render(<App />)
    await screen.findByTestId('screen-friends')
    expect(current()).toBe('friends')
    expect(seen.friends.friendCode).toBe('7F3Q9XWD')
    expect(window.location.hash).toBe('')
    act(() => seen.friends.onFriendCodeConsumed()); await settle()
    expect(seen.friends.friendCode).toBeNull()
  })

  it('ссылка #join=… у вошедшего — сразу «Мой круг» с кодом, код стерт из адреса', async () => {
    window.history.replaceState(null, '', '/kachalka-app/#join=7F3Q9XWD')
    render(<App />)
    await screen.findByTestId('screen-circle')
    expect(current()).toBe('circle')
    expect(seen.circle.joinCode).toBe('7F3Q9XWD')
    expect(window.location.hash).toBe('')
    act(() => seen.circle.onJoinCodeConsumed()); await settle()
    expect(seen.circle.joinCode).toBeNull()
  })

  it('«Вес и замеры»: из Профиля — назад в Профиль, не в Настройки', async () => {
    await boot()
    fireEvent.click(screen.getAllByRole('button', { name: 'Открыть профиль' })[0]); await settle()
    act(() => seen.profile.onOpenBody()); await settle()
    expect(current()).toBe('body')
    act(() => seen.body.onBack()); await settle()
    expect(current()).toBe('profile')
    expect(seen.profile.startInSettings).toBe(false)
  })

  it('под-экраны Настроек возвращают в Настройки (одноразовый интент)', async () => {
    await boot()
    fireEvent.click(screen.getAllByRole('button', { name: 'Открыть профиль' })[0]); await settle()
    for (const [open, name] of [['onOpenAppearance', 'appearance'], ['onOpenPushSettings', 'pushset'], ['onOpenMyExercises', 'myex'], ['onOpenWhatsNew', 'whatsnew']]) {
      act(() => seen.profile[open]()); await settle()
      expect(current()).toBe(name)
      act(() => seen[name].onBack()); await settle()
      expect(current()).toBe('profile')
      expect(seen.profile.startInSettings).toBe(true)
      act(() => seen.profile.onStartInSettingsConsumed()); await settle()
      expect(seen.profile.startInSettings).toBe(false)
    }
  })

  it('переходит с графика в Тренировки и восстанавливает выбранный период', async () => {
    await boot()
    act(() => seen.home.onOpenProgress('ex1')); await settle()
    const view = { exerciseId: 'ex1', period: 'custom', from: '2026-11-01', to: '2026-11-30' }
    act(() => seen.progress.onOpenWorkout('w1', view)); await settle()
    expect(current()).toBe('history')
    expect(seen.history.initialLink).toMatchObject({ id: 'w1', view })
    act(() => seen.history.onLinkConsumed()); await settle()
    expect(seen.history.initialLink).toBeNull()
    act(() => seen.history.onBackToProgress(view)); await settle()
    expect(current()).toBe('progress')
    expect(seen.progress.initialView).toEqual(view)
  })

  it('Главная → Восстановление → назад на Главную; Профиль → рекорд → Прогресс с упражнением', async () => {
    await boot()
    act(() => seen.home.onNavigate('freshness')); await settle()
    expect(current()).toBe('freshness')
    act(() => seen.freshness.onBack()); await settle()
    expect(current()).toBe('home')
    act(() => seen.home.onOpenProgress('ex1')); await settle()
    expect(current()).toBe('progress')
    expect(seen.progress.initialExerciseId).toBe('ex1')
    act(() => seen.progress.onConsumed()); await settle()
    expect(seen.progress.initialExerciseId).toBe(null)
    act(() => seen.progress.onOpenGoals()); await settle()
    expect(current()).toBe('profile')
  })

  it('профиль участника из Ленты и назад; свой — обычный Профиль', async () => {
    await boot()
    tab('Лента'); await settle()
    act(() => seen.feed.onOpenMember('u2', null)); await settle()
    expect(current()).toBe('member')
    expect(seen.member.memberId).toBe('u2')
    // вкладка «Лента» подсвечена и на профиле участника
    expect(within(document.querySelector('.tabbar')).getByText('Лента').closest('button')).toHaveClass('active')
    act(() => seen.member.onBack()); await settle()
    expect(current()).toBe('feed')
    act(() => seen.feed.onOpenMember('me', null)); await settle()
    expect(current()).toBe('profile')
  })

  it('вложенный экран держит предка смонтированным под собой (стек)', async () => {
    await boot()
    fireEvent.click(screen.getAllByRole('button', { name: 'Открыть профиль' })[0]); await settle()
    act(() => seen.profile.onOpenAdmin()); await settle()
    const routes = [...document.querySelectorAll('.nav-stack > [data-route]')].map((n) => n.dataset.route)
    expect(routes).toEqual(['profile', 'admin'])
    expect(document.querySelector('[data-route="profile"]')).toHaveClass('nav-underlay')
  })
})

describe('App: интенты «Тренировок»', () => {
  it('«+» — новая тренировка с любой вкладки; на «Тренировках» — без смены вкладки', async () => {
    await boot()
    fireEvent.click(document.querySelector('.side-new')); await settle()
    expect(current()).toBe('history')
    expect(seen.history.openNew).toBe(true)
    act(() => seen.history.onOpenNewConsumed()); await settle()
    expect(seen.history.openNew).toBe(false)
    fireEvent.click(document.querySelector('.side-new')); await settle()
    expect(current()).toBe('history')
    expect(seen.history.openNew).toBe(true)
  })

  it('«+» с Ленты: точка меню гаснет сразу, к «Тренировкам» не едет (fb_f3c1f386)', async () => {
    await boot()
    tab('Лента'); await settle()
    const nav = document.querySelector('.tabbar')
    expect(nav.dataset.dot).toBe('on')
    fireEvent.click(document.querySelector('.side-new')); await settle()
    // композер еще не сообщил о себе (заглушка onNewChange не зовет) — но «+» уже активна
    expect(current()).toBe('history')
    expect(nav.dataset.dot).toBe('off')
    expect(nav.querySelector('.tab.active')).toBeNull()
  })

  it('Ритм → календарь на день → «вернуться» к Ритму Главной', async () => {
    await boot()
    act(() => seen.home.onOpenCalendar('2026-10-01')); await settle()
    expect(current()).toBe('history')
    expect(seen.history.openCalendar).toBe('2026-10-01')
    act(() => seen.history.onOpenCalendarConsumed()); await settle()
    expect(seen.history.openCalendar).toBe(false)
    act(() => seen.history.onReturn()); await settle()
    expect(current()).toBe('home')
    expect(seen.home.focusRhythm).toBe(true)
    act(() => seen.home.onFocusRhythmConsumed()); await settle()
    expect(seen.home.focusRhythm).toBe(false)
  })

  it('пока хаб занят (композер), «+» утоплена', async () => {
    await boot()
    tab('Тренировки'); await settle()
    act(() => seen.history.onBusyChange(true)); await settle()
    expect(document.querySelector('.side-new')).toBeDisabled()
    expect(document.documentElement.dataset.composer).toBe('1')
    act(() => seen.history.onBusyChange(false)); await settle()
    expect(document.querySelector('.side-new')).not.toBeDisabled()
  })

  it('список шаблонов — «+» рабочая, но спокойная', async () => {
    await boot()
    expect(document.querySelector('.tab-add')).toHaveClass('tab-add--calm')
    expect(document.querySelector('.tab-add')).not.toBeDisabled()
    tab('Тренировки'); await settle()
    act(() => seen.history.onCalmChange(true)); await settle()
    expect(document.querySelector('.tab-add')).toHaveClass('tab-add--calm')
    expect(document.querySelector('.tab-add')).not.toBeDisabled()
    act(() => seen.history.onCalmChange(false)); await settle()
    expect(document.querySelector('.tab-add')).not.toHaveClass('tab-add--calm')
  })
})

describe('App: пуш при холодном старте', () => {
  it('пуш о реакции — сразу Лента с подсветкой карточки, параметр из адреса стерт', async () => {
    window.history.replaceState(null, '', `/kachalka-app/?push=${REACTION}`)
    await boot()
    expect(current()).toBe('feed')
    await settle()
    expect(seen.feed.flashId).toBe('11111111-2222-4333-8444-555555555555')
    expect(window.location.search).toBe('')
  })

  it('пуш о комментарии — Лента, подсветка и раскрытая ветка этой карточки', async () => {
    window.history.replaceState(null, '', `/kachalka-app/?push=${REACTION.replace('reaction-', 'comment-')}`)
    await boot()
    expect(current()).toBe('feed')
    await settle()
    expect(seen.feed.flashId).toBe('11111111-2222-4333-8444-555555555555')
    expect(seen.feed.thread).toMatchObject({ workoutId: '11111111-2222-4333-8444-555555555555', commentId: null })
  })

  it('пуш «Друзей» («N теперь в друзьях») — экран «Друзья»', async () => {
    window.history.replaceState(null, '', '/kachalka-app/?push=friend')
    render(<App />)
    await waitFor(() => expect(current()).toBe('friends'))
    expect(window.location.search).toBe('')
  })
})

// Ссылка открыта во вкладке, где приложение уже загружено: меняется только фрагмент
// (hashchange), страница не перезагружается (покрытие тестами 20.10.2026). Код или токен
// подхватываем и сразу стираем из адреса.
describe('App: ссылки при уже открытом приложении', () => {
  const TOKEN = 'A'.repeat(43)
  const go = async (hash) => {
    await act(async () => {
      window.history.replaceState(null, '', '/kachalka-app/' + hash)
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
  }
  const shown = () => document.querySelector('[data-testid^="screen-"]')?.dataset.testid.slice(7)

  it('без учетки: #friend=, #join=, #reset=, #invite= — свой экран, адрес чистый', async () => {
    mockUser = null
    render(<App />)
    await screen.findByTestId('screen-login')
    await go('#friend=7f3q-9xwd')
    expect(shown()).toBe('invite')
    expect(seen.invite.friend).toBe('7F3Q9XWD')
    expect(window.location.hash).toBe('')
    act(() => seen.invite.onCancel())
    await go('#join=7F3Q9XWD')
    expect(seen.invite.code).toBe('7F3Q9XWD')
    act(() => seen.invite.onCancel())
    await go('#reset=' + TOKEN)
    expect(shown()).toBe('reset')
    expect(window.location.hash).toBe('')
    act(() => seen.reset.onCancel())
    await go('#invite=' + TOKEN)
    expect(shown()).toBe('invite')
    expect(seen.invite.token).toBe(TOKEN)
    expect(window.location.hash).toBe('')
    await go('#что-то-другое')
    expect(shown()).toBe('invite')
  })

  it('вошедший: #friend= — экран «Друзья» с кодом, #join= — «Мой круг» с кодом', async () => {
    await boot()
    await go('#friend=7F3Q9XWD')
    await waitFor(() => expect(current()).toBe('friends'))
    expect(seen.friends.friendCode).toBe('7F3Q9XWD')
    act(() => seen.friends.onFriendCodeConsumed())
    await go('#join=7F3Q9XWD')
    await waitFor(() => expect(current()).toBe('circle'))
    expect(seen.circle.joinCode).toBe('7F3Q9XWD')
  })

  it.each([
    ['#invite=' + TOKEN, 'ссылке'],
    ['#friend=7F3Q9XWD', 'коду друга'],
    ['#join=7F3Q9XWD', 'коду круга'],
  ])('%s: зарегистрировался по %s — заявка забыта, новичку приветствие, вход, экран регистрации закрыт', async (hash) => {
    mockUser = null
    render(<App />)
    await screen.findByTestId('screen-login')
    await go(hash)
    expect(shown()).toBe('invite')
    await act(async () => { await seen.invite.onRegistered({ id: 'n1', name: 'Вася' }) })
    expect(clearPending).toHaveBeenCalledOnce()
    expect(markWelcomePending).toHaveBeenCalledWith('n1')
    expect(session.handleLogin).toHaveBeenCalledWith({ id: 'n1', name: 'Вася' })
    expect(shown()).toBe('login') // сессию в тесте поднимает заглушка useSession — ее нет
  })

  it('новый PIN по ссылке — вход и экран сброса закрыт', async () => {
    mockUser = null
    render(<App />)
    await screen.findByTestId('screen-login')
    await go('#reset=' + TOKEN)
    await act(async () => { await seen.reset.onDone({ id: 'me', name: 'Саня' }) })
    expect(session.handleLogin).toHaveBeenCalledWith({ id: 'me', name: 'Саня' })
    expect(shown()).toBe('login')
  })

  it('у старой учетки нет логина — сначала «Придумай логин»', async () => {
    loginSetupState.needed = true
    try {
      render(<App />)
      expect(await screen.findByTestId('screen-loginsetup')).toBeInTheDocument()
    } finally {
      loginSetupState.needed = false
    }
  })
})

describe('App: удаление аккаунта и стартовые листы', () => {
  it('аккаунт удален — сначала выход, потом стирается локальное этой учетки', async () => {
    const order = []
    session.handleLogout.mockImplementationOnce(async () => { order.push('logout') })
    vi.mocked(wipeLocalAccount).mockImplementationOnce(async (id) => { order.push('wipe ' + id) })
    await boot()
    fireEvent.click(document.querySelector('.side-profile')); await settle() // профиль в боковой колонке
    expect(current()).toBe('profile')
    await act(async () => { await seen.profile.onAccountDeleted() })
    expect(order).toEqual(['logout', 'wipe me'])
  })

  it('из Профиля — в Ленту; бренд в боковой колонке — на Главную', async () => {
    await boot()
    fireEvent.click(document.querySelector('.side-profile')); await settle()
    act(() => seen.profile.onOpenFeed()); await settle()
    expect(current()).toBe('feed')
    fireEvent.click(screen.getByRole('button', { name: 'На главную' })); await settle()
    expect(current()).toBe('home')
  })

  it('приветствие новичка: «Записать первую тренировку» — лист закрыт, открыта новая тренировка', async () => {
    launch.welcome = true
    await boot()
    fireEvent.click(screen.getByRole('button', { name: 'Записать первую тренировку' })); await settle()
    expect(closers.closeWelcome).toHaveBeenCalled()
    expect(current()).toBe('history')
    expect(seen.history.openNew).toBe(true)
  })

  it('«Что нового» → «Все обновления» — экран обновлений; лист про пуши — «Включить» для своей учетки', async () => {
    launch.whatsNew = { version: '1.7.1', date: '2026-10-28', main: ['🚀 Быстрее'], minor: [] }
    const { unmount } = render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Все обновления' })); await settle()
    expect(closers.closeWhatsNew).toHaveBeenCalled()
    expect(current()).toBe('whatsnew')
    unmount()
    Object.assign(launch, { whatsNew: null, pushAsk: true })
    vi.mocked(enablePush).mockResolvedValueOnce(true)
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Включить' }))
    await waitFor(() => expect(closers.closePushAsk).toHaveBeenCalledWith(true))
    expect(enablePush).toHaveBeenCalledWith('me')
  })
})
