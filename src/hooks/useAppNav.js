import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { appendPushLog, onPushOpen, PENDING_RECHECK_MS, pushIntentFromUrl, takePendingPushUrl, takeTappedPushUrl } from '../lib/pushIntent.js'
import { onResume } from '../lib/appEvents.js'
import { emitReselect } from '../lib/appEvents.js'
import { transitionKind, isNested, nextScreenStack, initialScreenStack } from '../lib/screenNav.js'
import { storageGet, storageSet } from '../lib/safeStorage.js'
import { captureAnchor, useScrollAnchorRestore } from './useScrollAnchor.js'
import { edgeSwipeAvailable, useEdgeSwipeBack } from './useEdgeSwipeBack.js'
import { scrollToTop, settleScroll } from '../lib/scrollBox.js'
import { reloadForUpdatePush } from '../lib/launchUpdate.js'

// Навигация приложения (вынесено из App.jsx в v6.14.1, код — дословно): активная
// вкладка и стек вложенных экранов (анимация, прокрутка, свайп «назад»), одноразовые
// интенты для экранов (новая тренировка, календарь, упражнение в Прогрессе, возврат
// к Настройкам/Ритму, подсветка в Ленте, фокус обращения) и применение пуша после
// входа. Новый вложенный роут — в NESTED_ROUTES (lib/screenNav.js) и в nestedBack().
// Поведение держит App.nav.test.jsx.

// Сколько горит подсветка карточки, к которой привел пуш (мс).
const FEED_FLASH_MS = 2400
// Якорь «к тренировке из пуша»: карточка встает чуть ниже верха экрана. Ждем ее
// дольше обычного возврата — при холодном старте Лента еще грузит экран и кэш.
// center (v8.9.8): карточка серединой в середину экрана — видны и тренировка, и реакции под ней.
const pushAnchor = (workoutId) => ({ anchor: `feed-${workoutId}`, offset: 12, scrollTop: 0, ms: 2500, center: true })
// Запрос «открой ветку комментариев» для Ленты: новый seq на каждый переход (fb_2277554b).
const nextThread = (prev, workoutId, commentId = null) => ({ workoutId, commentId, seq: (prev?.seq ?? 0) + 1 })
const TAB_KEY = 'gym_app_tab'

// Пуш «вышла новая версия» нажали у уже запущенного приложения (19.10.2026): любым путем —
// сообщением SW, записью в кэше или «пуша нет в шторке» — уходим на сплэш обновления
// (lib/launchUpdate.js reloadForUpdatePush). Посреди записи тренировки — только плашка.
function openUpdateFromPush() {
  reloadForUpdatePush({
    versionUrl: `${import.meta.env.BASE_URL}version.json`,
    currentVersion: __APP_VERSION__,
    composerOpen: document.documentElement.dataset.composer === '1',
  }).then((r) => appendPushLog('update', r), () => {})
}
// Намерение из пуша: «обновись» навигации не касается — сразу на сплэш, прочее — экранам.
function routeIntent(intent, setPushIntent) {
  if (intent?.type === 'update') openUpdateFromPush()
  else if (intent) setPushIntent(intent)
}

// Вкладка таббара (не вложенный экран и не Профиль).
const isMainTab = (t) => Boolean(t) && t !== 'profile' && !isNested(t)

export function useAppNav(user) {
  // Нажатие на пуш (v6.7.2): service worker открывает приложение с `?push=<tag>`
  // или, если оно уже открыто, присылает сообщение. Намерение ждет входа и
  // применяется один раз (см. эффект ниже); до входа просто лежит.
  const [pushIntent, setPushIntent] = useState(() => pushIntentFromUrl(window.location.href))
  // Активная вкладка переживает F5 (sessionStorage). Дефолт — 'home' (Главная,
  // «5 секунд после открытия»). Старое значение 'workout' (вкладки больше нет)
  // проваливается в дефолт.
  const [tab, setTab] = useState(() => {
    // Холодный старт с пуша о реакции — сразу Лента, без кадра Главной.
    if (['reaction', 'comment'].includes(pushIntentFromUrl(window.location.href)?.type)) return 'feed'
    const saved = storageGet('sessionStorage', TAB_KEY)
    if (saved === 'member') return 'feed' // id участника не переживает F5 → назад в Ленту
    return saved && saved !== 'workout' ? saved : 'home'
  }) // 'home' | 'history' | 'feed' | 'progress' | 'notif' | 'profile' | 'admin' | 'freshness' | 'myex' | 'achievements' | 'appearance' | 'pushset' | 'body'

  // Чей профиль открыт на вложенном роуте 'member' (v6.7.0, тап по участнику в Ленте/рейтинге).
  const [memberId, setMemberId] = useState(null)
  // Откуда ушли в профиль (v6.7.1): якорь прокрутки Ленты — «Назад» возвращает к той
  // же карточке/строке рейтинга, а не в начало Ленты.
  const feedAnchorRef = useRef(null)
  const [memberThreadReturn, setMemberThreadReturn] = useState(null)
  const memberReturnPending = useRef(false)
  const memberFromRef = useRef(null) // вкладка, откуда открыли профиль участника
  const [feedRestore, setFeedRestore] = useState(null)

  // Упражнение, с которым открыть «Прогресс» (проброс из ЛК по тапу на рекорд).
  const [workoutLink, setWorkoutLink] = useState(null)
  const [progressView, setProgressView] = useState(null)
  const [progressExId, setProgressExId] = useState(null)

  // Интент «открой сразу новую тренировку» для хаба «Тренировки» (тот же прием,
  // что и progressExId: одноразовый флаг, хаб его считывает и гасит через
  // onOpenNewConsumed). Взводится плавающей кнопкой «+» и кнопками Главной —
  // так запись начинается в ОДИН тап, минуя список.
  const [openNewWorkout, setOpenNewWorkout] = useState(false)

  // Интент «открой календарь тренировок» (v6.3.0, ссылка из Ритма Главной).
  // false — нет интента; null — календарь на сегодня; 'YYYY-MM-DD' — сразу этот день.
  const [calendarIntent, setCalendarIntent] = useState(false)

  // Подсветка карточки Ленты, к которой привел пуш о реакции (v6.7.3): id
  // тренировки на пару секунд, потом гаснет сама.
  const [feedFlashId, setFeedFlashId] = useState(null)
  // Пуш о комментарии (19.10.2026): у этой карточки ветка раскрыта. Не гасим: сброс
  // перемонтировал бы ветку свернутой; следующий переход просто заменит запрос.
  // { workoutId, commentId, seq } (fb_2277554b): commentId — на каком комментарии открыть ветку,
  // seq — каждый переход открывает ветку заново (Лента в стеке не перемонтируется, а лист
  // с прошлого раза мог быть закрыт). Переход без ветки (реакция) запрос снимает.
  const [feedThread, setFeedThread] = useState(null)
  const dismissFeedThread = (thread) => setFeedThread((current) => current === thread ? null : current)
  // Обращение, к которому привел пуш с ответом разработчика (v6.11.0).
  const [feedbackFocus, setFeedbackFocus] = useState(null)
  useEffect(() => {
    if (!feedFlashId) return
    const t = setTimeout(() => setFeedFlashId(null), FEED_FLASH_MS)
    return () => clearTimeout(t)
  }, [feedFlashId])

  // Уже открытое приложение: адрес не меняется, service worker шлет сообщение. Слушатель
  // ставит main.jsx до рендера (lib/pushIntent.js startPushListener), здесь — подписка.
  useEffect(() => onPushOpen((url) => routeIntent(pushIntentFromUrl(url), setPushIntent)), [])

  // Нажатие, не дошедшее сообщением (v8.9.2, iPhone: свернутая PWA «заморожена»): SW
  // положил адрес в кэш — забираем при открытии, возврате на экран и фокусе окна.
  // Холодный старт с `?push=` в адресе — запись только снимаем, намерение уже есть.
  useEffect(() => {
    let alive = true
    // Нет записи о нажатии — свернутая PWA на iPhone (нажатие не дошло до SW): смотрим
    // последний пуш и шторку (lib/pushIntent.js takeTappedPushUrl, v8.9.6).
    const tapped = async () => {
      const reg = await navigator.serviceWorker?.getRegistration?.().catch(() => null)
      return reg ? takeTappedPushUrl(reg) : null
    }
    const pull = (apply = true) => takePendingPushUrl()
      .then((url) => url ?? (apply ? tapped() : null))
      .then((url) => {
        const intent = url && apply ? pushIntentFromUrl(url) : null
        if (alive) routeIntent(intent, setPushIntent)
      })
    // v8.9.3: iPhone сначала показывает приложение (запуск или возврат из фона) и только потом
    // отдает нажатие SW — запись появляется позже нашей проверки. Поэтому после запуска,
    // возврата и фокуса проверяем серией (PENDING_RECHECK_MS), а не один раз.
    let timers = []
    const burst = (apply = true) => {
      timers.forEach(clearTimeout)
      pull(apply)
      timers = PENDING_RECHECK_MS.map((ms) => setTimeout(() => pull(), ms))
    }
    burst(!pushIntentFromUrl(window.location.href))
    appendPushLog('start', pushIntentFromUrl(window.location.href) ? 'с адресом пуша' : document.visibilityState)
    const off = onResume(() => { appendPushLog('resume'); burst() })
    const onFocus = () => burst()
    window.addEventListener('focus', onFocus)
    return () => { alive = false; timers.forEach(clearTimeout); off(); window.removeEventListener('focus', onFocus) }
  }, [])

  // Вернуться из календаря/тренировки обратно к Ритму Главной (v6.3.5): Главная
  // докручивает до блока «Ритм» и гасит флаг.
  const [focusRhythm, setFocusRhythm] = useState(false)

  // Под-экраны Настроек (Оформление, Каталог, Админка) возвращают к списку Настроек,
  // а не в корень Профиля (v6.3.5). Одноразовый интент, Профиль его гасит.
  const [openSettings, setOpenSettings] = useState(false)

  // Запоминаем активную вкладку
  useEffect(() => { storageSet('sessionStorage', TAB_KEY, tab) }, [tab])

  // Скроллится не окно, а внутренняя .content (overflow-y:auto, см. index.css).
  // Тап по кнопке вкладки всегда возвращает ее контент в самый верх — в т.ч.
  // повторный тап по уже активной вкладке (как «прокрутка наверх» в iOS).
  const contentRef = useRef(null)
  // Текущий экран (.screen-anim) — его двигает свайп назад от края.
  const screenRef = useRef(null)
  // Вкладки — fade, вход во вложенный экран — сдвиг справа. Предки остаются
  // смонтированными для свайпа: возврат раскрывает их без новой анимации входа.
  // Производное от прошлого рендера храним в состоянии, без чтения ref в рендере.
  const [routeAnim, setRouteAnim] = useState({ tab, kind: 'fade', stack: initialScreenStack(tab) })
  if (routeAnim.tab !== tab) setRouteAnim({ tab, kind: routeAnim.stack.includes(tab) ? 'pop' : transitionKind(routeAnim.tab, tab), stack: nextScreenStack(routeAnim.stack, tab) })
  // Свайп назад — только iOS «на экране Домой»: там у системы своего жеста нет.
  const [edgeSwipeOn] = useState(edgeSwipeAvailable)
  // Внутри вложенного экрана открыт свой слой (раздел Админки, упражнение в каталоге, 23.10.2026):
  // свайп «назад» ведет его (components/ui/NavLayers.jsx), а не весь маршрут. Смена вкладки сбрасывает.
  const [innerNav, setInnerNav] = useState(false)
  const [innerNavTab, setInnerNavTab] = useState(tab)
  if (innerNavTab !== tab) { setInnerNavTab(tab); if (innerNav) setInnerNav(false) }
  // Сбрасываем позицию ПОСЛЕ React-commit нового экрана. requestAnimationFrame
  // из обработчика мог сработать еще на длинном Профиле до commit вкладки, и
  // «Прогресс» наследовал нижнюю позицию скролла.
  // settleScroll (v6.15.0): на iPhone обычный scrollTo во время инерции игнорировался —
  // новый экран вставал внизу или пустым до тапа.
  useLayoutEffect(() => {
    const top = routeAnim.kind === 'pop' ? Number(screenRef.current?.dataset.scrollTop || 0) : 0
    return settleScroll(contentRef.current, top)
  }, [tab, routeAnim.kind])
  // …кроме возврата из профиля участника: Лента встает туда, откуда ушли.
  useScrollAnchorRestore(contentRef, tab === 'feed' ? feedRestore : null, () => setFeedRestore(null))

  // Последняя вкладка таббара перед Профилем: форма обращения живет в Профиле, и корень стека там всегда
  // «Профиль» — «Открыто с:» должно называть вкладку, откуда пришли (fb_89880c2d).
  const [lastMainTab, setLastMainTab] = useState(() => (isMainTab(tab) ? tab : null))
  function goTab(next) {
    if (next !== tab && isMainTab(tab)) setLastMainTab(tab)
    if (screenRef.current) screenRef.current.dataset.scrollTop = String(contentRef.current?.scrollTop || 0)
    // Повторный тап по уже открытой вкладке — контент не меняется: плавно
    // возвращаем его наверх (как «прокрутка к началу» в iOS) + сигнал «обнови меня»
    // (напр. Лента перезапрашивает посты).
    if (next === tab) {
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      // Недоигравшая подгонка «вернуться к карточке» после профиля друга не должна
      // спорить с тапом «наверх»; сам подъем — с подстраховкой для iPhone (v8.7.0).
      if (next === 'feed') setFeedRestore(null)
      scrollToTop(contentRef.current, { smooth: !reduce })
      emitReselect(next)
      return
    }
    // Переход на другую вкладку. Прокрутку после commit делает layout-effect
    // выше: обработчик не пытается угадать момент рендера через rAF.
    setTab(next)
  }

  // «Уведомления» открываются колокольчиком с любой вкладки — «назад» ведет туда,
  // откуда пришли (РЕВЬЮ-КОДА-2026-10-02: у экрана не было общей BackButton).
  // После F5 на самом экране источника нет — на Главную.
  const notifFromRef = useRef(null)
  function openNotif() {
    if (tab !== 'notif') notifFromRef.current = tab
    goTab('notif')
  }
  function backFromNotif() {
    goTab(notifFromRef.current ?? 'home')
    notifFromRef.current = null
  }

  // Связка ЛК → «Прогресс»: открыть вкладку с заранее выбранным упражнением.
  function openProgressFor(exerciseId) {
    setProgressExId(exerciseId)
    goTab('progress')
  }

  // «Записать тренировку» откуда угодно: взводим интент и уходим на вкладку
  // «Тренировки» — хаб при монтировании/обновлении сразу откроет композер.
  // Порядок важен: интент ставим ДО смены вкладки, иначе хаб успеет отрисовать
  // список и мелькнет лишний кадр.
  // Если вкладка «Тренировки» уже открыта (FAB висит над списком), идем в обход
  // goTab: тот на повторном тапе шлет `reselect`, а хаб теперь понимает его как
  // «вернись к списку» и погасил бы только что взведенный интент. Прокрутку
  // наверх делаем сами — смены вкладки, а значит и layout-эффекта, не будет.
  function openWorkoutFromProgress(id, view) {
    setWorkoutLink({ id, view, userId: user.id })
    goTab('history')
  }
  function returnToProgress(view) {
    setProgressView(view)
    openProgressFor(view.exerciseId)
  }
  function openCalendarAt(day) {
    setCalendarIntent(day ?? null)
    goTab('history')
  }

  // Профиль участника из Ленты/рейтинга. Свой — это обычный «Профиль».
  function openMember(id, anchor, threadReturn = null) {
    if (!id) return
    if (id === user?.id) { goTab('profile'); return }
    // Откуда открыли (v8.9.2): из «Друзей» «назад» вел в Ленту — теперь туда, откуда пришли.
    if (tab !== 'member') {
      memberFromRef.current = tab
      feedAnchorRef.current = tab === 'feed' ? captureAnchor(contentRef.current, anchor) : null
      setMemberThreadReturn(tab === 'feed' ? threadReturn : null)
    }
    setMemberId(id)
    goTab('member')
  }

  function backFromMember() {
    const from = memberFromRef.current
    if (from && from !== 'feed') { goTab(from); return }
    const thread = memberThreadReturn
    function restore() {
      setFeedRestore(feedAnchorRef.current)
      setMemberThreadReturn(null)
      if (thread) setFeedThread((previous) => ({ ...nextThread(previous, thread.workoutId), scrollTop: thread.scrollTop }))
      goTab('feed')
    }
    if (memberReturnPending.current) return
    if (!thread || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      || !document.startViewTransition || !window.CSS?.supports?.('selector(:active-view-transition-type(comment-return))')) {
      restore()
      return
    }
    memberReturnPending.current = true
    const transition = document.startViewTransition({
      types: ['comment-return'],
      update: () => {
        flushSync(restore)
        memberReturnPending.current = false
      },
    })
    // Скрытая вкладка может пропустить анимацию, но update всё равно отработает.
    transition.ready.catch(() => {})
  }

  // «Обратная связь» (16.10, fb_536826f3 + fb_bb404b7e): «назад» — туда, откуда открыли
  // (из «Уведомлений» — обратно в них, а не в Профиль), фокус обращения — разовый: гаснет
  // при уходе с экрана, и вход из Профиля больше не прыгает к старому уведомлению.
  const feedbackFromRef = useRef(null)
  const tabRef = useRef(tab) // вкладка на момент пуша (эффект пуша не зависит от tab)
  useEffect(() => { tabRef.current = tab }, [tab])
  function openFeedback(id = null) {
    if (tab !== 'feedback') feedbackFromRef.current = tab
    setFeedbackFocus(id)
    goTab('feedback')
  }
  function backFromFeedback() {
    const from = feedbackFromRef.current
    feedbackFromRef.current = null
    setFeedbackFocus(null)
    goTab(from && from !== 'feedback' ? from : 'profile')
  }

  function backToRhythm() {
    setFocusRhythm(true)
    goTab('home')
  }

  function backToSettings() {
    setOpenSettings(true)
    goTab('profile')
  }

  // «Мой круг», «Друзья», «Достижения», «Вес» открываются не только из Профиля (fb_06921ee4: «Мой круг»
  // из Ленты свайпом возвращал в Профиль, хотя под экраном была Лента) — «назад» к экрану под ним в стеке.
  function backToParent() {
    const { stack } = routeAnim
    const parent = stack[stack.length - 1] === tab ? stack[stack.length - 2] : null
    goTab(parent ?? 'profile')
  }

  // «Назад» вложенного экрана — тот же, что у его кнопки «‹» (см. рендер ниже).
  function nestedBack() {
    switch (tab) {
      case 'notif': return backFromNotif()
      case 'member': return backFromMember()
      case 'freshness': return goTab('home')
      case 'feedback': return backFromFeedback()
      case 'admin': return goTab('profile')
      case 'progress': case 'achievements': case 'circle': case 'friends': case 'body': return backToParent()
      case 'myex': case 'whatsnew': case 'appearance': case 'pushset': return backToSettings()
      default: return undefined
    }
  }
  // Ветка живёт в портале, подложка маршрута показала бы Ленту вместо неё.
  const previewParent = tab !== 'member' || memberThreadReturn == null
  useEdgeSwipeBack(contentRef, screenRef, nestedBack, edgeSwipeOn && Boolean(user) && isNested(tab) && !innerNav, previewParent)

  // Применяем намерение пуша, когда человек вошел: Лента + прокрутка к оцененной
  // тренировке тем же якорем, что «Назад» из профиля друга. Карточки нет (старше
  // окна Ленты) — якорь не найдется, и Лента встанет в начало. Идем в обход goTab:
  // на уже открытой Ленте тот прислал бы `reselect` и уехал бы наверх.
  useEffect(() => {
    if (!user?.id || !pushIntent) return
    appendPushLog('apply', pushIntent.type)
    if (pushIntent.type === 'reaction' || pushIntent.type === 'comment') {
      setFeedRestore(pushAnchor(pushIntent.workoutId))
      setFeedFlashId(pushIntent.workoutId)
      if (pushIntent.type === 'comment') setFeedThread((t) => nextThread(t, pushIntent.workoutId))
      else setFeedThread(null)
      setTab('feed')
    }
    // Ответ на обращение (v6.11.0) — экран обратной связи с подсветкой этого обращения.
    if (pushIntent.type === 'feedback') {
      if (tabRef.current !== 'feedback') feedbackFromRef.current = tabRef.current
      setFeedbackFocus(pushIntent.feedbackId)
      setTab('feedback')
    }
    // Отдых закончился (v8.8.0) — обратно в композер новой тренировки.
    if (pushIntent.type === 'rest') {
      setOpenNewWorkout(true)
      setTab('history')
    }
    // Заявка в друзья / новый друг (15.10.2026) — экран «Друзья».
    if (pushIntent.type === 'friend') setTab('friends')
    setPushIntent(null)
  }, [user?.id, pushIntent])

  // Тап по уведомлению о реакции / комментарии (26.10.2026, fb_9c8b8517) — как пуш: Лента у этой тренировки,
  // thread — ветка комментариев раскрыта; строка — id комментария, на котором ее открыть (fb_2277554b).
  function openFeedWorkout(workoutId, thread = false) {
    if (!workoutId) return
    setFeedRestore(pushAnchor(workoutId))
    setFeedFlashId(workoutId)
    if (thread) setFeedThread((t) => nextThread(t, workoutId, typeof thread === 'string' ? thread : null))
    else setFeedThread(null)
    setTab('feed')
  }

  function startNewWorkout() {
    setOpenNewWorkout(true)
    if (tab === 'history') {
      settleScroll(contentRef.current, 0)
      return
    }
    goTab('history')
  }


  return {
    tab, setTab, routeAnim, contentRef, screenRef, edgeSwipeOn, setInnerNav,
    memberId, feedRestore, progressExId, setProgressExId, openNewWorkout, setOpenNewWorkout,
    workoutLink, setWorkoutLink, progressView, setProgressView, openWorkoutFromProgress, returnToProgress,
    calendarIntent, setCalendarIntent, feedFlashId, feedThread, dismissFeedThread, feedbackFocus, openFeedback, backFromFeedback, lastMainTab,
    focusRhythm, setFocusRhythm, openSettings, setOpenSettings,
    goTab, openNotif, backFromNotif, openProgressFor, openCalendarAt, openMember, backFromMember,
    backToRhythm, backToSettings, backToParent, nestedBack, startNewWorkout, setPushIntent, openFeedWorkout
  }
}
