import { normalizeName } from '../lib/similar.js'
import PhaseTag from '../components/workout/PhaseTag.jsx'
import { localYmd } from '../lib/calendar.js'
import Chevron from '../components/ui/Chevron.jsx'
import MenuRow from '../components/ui/MenuRow.jsx'
import { useState, useMemo, useEffect, useRef } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { getWorkouts, saveTemplate } from '../db/repo.js'
import { syncNow } from '../db/sync.js'
import { matchesGroup, availableGroups } from '../lib/dayTags.js'
import MuscleTags from '../components/workout/MuscleTags.jsx'
import { exerciseMetric } from '../lib/metric.js'
import SetsCells from '../components/workout/SetsCells.jsx'
import { exportWorkouts } from '../lib/exportWorkout.js'
import { useExportSelection } from '../hooks/useExportSelection.js'
import WorkoutScreen from './WorkoutScreen.jsx'
import TemplatesScreen from './TemplatesScreen.jsx'
import CardsSkeleton from '../components/ui/CardsSkeleton.jsx'
import ExportBar from '../components/workout/ExportBar.jsx'
import CheckIcon from '../components/ui/CheckIcon.jsx'
import Icon from '../components/ui/Icon.jsx'
import WorkoutFinishSheet from '../components/workout/WorkoutFinishSheet.jsx'
import NextWorkoutPlan from '../components/workout/NextWorkoutPlan.jsx'
import WorkoutCalendar from '../components/workout/WorkoutCalendar.jsx'
import { defaultTemplateName, templateExercisesFromWorkout } from '../lib/templateFromWorkout.js'
import { HAPTIC, vibrate } from '../lib/haptics.js'
import { onReselect } from '../lib/appEvents.js'
import { fmtCardDate, workoutStartTime } from '../lib/dates.js'
import { settleScroll } from '../lib/scrollBox.js'
import { useEdgeSwipeBack } from '../hooks/useEdgeSwipeBack.js'


function summarize(w) {
  const entries = w.entries ?? []
  const exCount = entries.length
  const setCount = entries.reduce((n, e) => n + (e.sets?.length ?? 0), 0)
  return { exCount, setCount }
}

// Десктоп vs мобайл: на широком экране (≥900px) хаб «Мои тренировки» — master-
// detail (список слева, редактор справа), на мобиле — прежний полноэкранный свап.
// Подписка на matchMedia, чтобы раскладка менялась и при ресайзе окна.
function useMediaQuery(query) {
  const [match, setMatch] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(query).matches
  )
  useEffect(() => {
    const m = window.matchMedia(query)
    const on = () => setMatch(m.matches)
    on()
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [query])
  return match
}

// Хаб «Мои тренировки»: список тренировок + вход в композер/деталь.
//   selected === null → список
//   selected === 'new' → новая тренировка
//   selected === <id>  → деталь существующей
//
// Пропсы связи с App:
//   openNew            — одноразовый интент «открой сразу новую тренировку»
//                        (плавающая «+» и кнопки Главной); гасится через
//                        onOpenNewConsumed, чтобы не переоткрывать композер.
//   onBusyChange(bool) — хаб ушел в под-вид (композер/деталь/редактор шаблона) или включил
//                        режим выбора для экспорта: App утапливает «+» меню.
//   onNewChange(bool)  — открыт композер НОВОЙ тренировки (27.10.2026, fb_9b86c8f0): точка меню
//                        гаснет, «Тренировки» не подсвечены.
//   onCalmChange(bool) — открыт список шаблонов (19.10.2026): «+» рабочая, но «спокойная»,
//                        как на вложенных экранах. До этого шаблоны считались «занятым»
//                        под-видом — наследие плавающей «+» v5, и кнопка была утоплена.
//   openCalendar       — одноразовый интент «открой календарь» (v6.3.0): false —
//                        нет; null — на сегодня; 'YYYY-MM-DD' — сразу этот день.
//   onReturn()         — календарь открыт из Ритма Главной: закрытие календаря или
//                        «назад» из открытой в нем тренировки возвращают в Ритм (v6.3.5).
//   contentRef, edgeSwipeOn — скроллер приложения и «свайп назад доступен» (iOS-PWA,
//                        активная вкладка): открытая тренировка закрывается свайпом (v8.4.0).
export default function HistoryScreen({
  user,
  initialLink = null,
  onLinkConsumed,
  onBackToProgress,
  openNew = false,
  onOpenNewConsumed,
  openCalendar = false,
  onOpenCalendarConsumed,
  onReturn,
  onBusyChange,
  onNewChange,
  onCalmChange,
  onOpenProgress,
  onOpenBadge,
  contentRef,
  edgeSwipeOn = false,
}) {
  const workouts = useLiveQuery(() => getWorkouts(user.id), [user.id])
  const loading = workouts === undefined
  // useMemo, а не голое `workouts ?? []`: при загрузке (workouts===undefined) `?? []`
  // давал бы НОВЫЙ [] на каждый рендер → deps производных useMemo (groups/shown)
  // менялись бы каждый раз и мемоизация не работала. Мемо-обертка держит ссылку
  // стабильной (пустой массив един, пока workouts не приедет).
  const list = useMemo(() => workouts ?? [], [workouts])

  const isDesktop = useMediaQuery('(min-width: 900px)')

  const [selected, setSelected] = useState(initialLink?.id ?? null)
  const [origin, setOrigin] = useState(initialLink)
  if (origin && selected !== origin.id) setOrigin(null)
  useEffect(() => {
    if (initialLink) onLinkConsumed?.()
  }, [initialLink, onLinkConsumed])
  const [finishResult, setFinishResult] = useState(null)
  const [finishTemplate, setFinishTemplate] = useState({ status: 'idle', message: null })
  // Фильтр по группе мышц (null = «Все»). Чипы строим только из реально
  // встречающихся групп, чтобы не показывать пустые.
  const [filter, setFilter] = useState(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const term = normalizeName(query)
  const [monthFilter, setMonthFilter] = useState(null)
  // Календарь (v6.3.0): false — закрыт, иначе { date } — с какого дня открыть.
  const [calendar, setCalendar] = useState(false)
  // Пришли из Ритма (интент календаря) — выход из этой «вылазки» ведет обратно на Главную.
  const [fromRhythm, setFromRhythm] = useState(false)
  // Тренировку открыли из календаря: { date } — день, на котором он стоял.
  // «Назад» из нее возвращает календарь на тот же месяц и день, а не в список
  // (РЕВЬЮ-КОДА-2026-10-02). null — открыли из списка/интента.
  const [calendarReturn, setCalendarReturn] = useState(null)
  const groups = useMemo(() => availableGroups(list), [list])
  const shown = useMemo(
    () => list.filter((w) => matchesGroup(w.entries, filter) &&
      (!term || w.entries?.some(e => normalizeName(e.exercise?.name).includes(term))) && (!monthFilter || localYmd(w.performed_at).startsWith(monthFilter))),
    [list, filter, monthFilter, term]
  )

  // Режим экспорта: мультивыбор тренировок из списка → выгрузка в JSON. Общий хук
  // с «Шаблонами» (useExportSelection). «Все» берет отфильтрованный shown, выгрузка
  // — из полного list.
  const { selectMode, picked, toggleSelectMode, togglePick, pickAll, exportPicked } =
    useExportSelection(exportWorkouts)

  // Интент «открой календарь» из App (ссылка Ритма на Главной): считываем и гасим.
  useEffect(() => {
    if (openCalendar === false) return
    setSelected(null)
    setCalendarReturn(null)
    const targetMonth = typeof openCalendar === 'object' ? openCalendar?.month : null
    setMonthFilter(targetMonth ?? null)
    setQuery('')
    if (targetMonth) setFilter(null)
    setCalendar({ date: targetMonth ? `${targetMonth}-01` : openCalendar, monthOnly: Boolean(targetMonth) })
    setFromRhythm(Boolean(onReturn) && !targetMonth)
    onOpenCalendarConsumed?.()
  }, [openCalendar, onOpenCalendarConsumed, onReturn])

  // Закрыть календарь / тренировку: из Ритма — назад в Ритм, иначе — к списку.
  function backFromRhythmOr(fallback) {
    if (fromRhythm) {
      setFromRhythm(false)
      onReturn?.()
      return
    }
    fallback()
  }
  function closeSelected() {
    if (origin) { onBackToProgress(origin.view); return }
    if (calendarReturn) {
      // Вернулись туда, откуда пришли, — в календарь. Флаг Ритма не трогаем:
      // закрытие календаря после этого по-прежнему ведет в Ритм (v6.3.5).
      setSelected(null)
      setCalendar(calendarReturn)
      setCalendarReturn(null)
      return
    }
    backFromRhythmOr(() => setSelected(null))
  }

  // «Копировать тренировку» (26.10.2026): черновик уже собран WorkoutScreen — открываем новую.
  // «Назад» из нее — к списку, а не в календарь/Ритм, откуда открывали копируемую.
  function openCopied() {
    setSelected('new')
    setFromRhythm(false)
    setCalendarReturn(null)
  }

  // Интент «сразу новая тренировка» из App (плавающая «+» / кнопки Главной).
  // Считываем и тут же гасим у родителя: иначе повторный рендер снова уводил бы
  // в композер после возврата к списку.
  useEffect(() => {
    if (!openNew) return
    setSelected('new')
    setFromRhythm(false)
    setCalendarReturn(null)
    onOpenNewConsumed?.()
  }, [openNew, onOpenNewConsumed])

  // Тап по УЖЕ активной вкладке «Тренировки» = выход из под-вида к списку.
  // Раньше он не делал ничего: человек, зашедший в композер с Главной, жал
  // «Тренировки» (ожидая попасть в список — там шаблоны и история) и оставался
  // на том же экране; единственным выходом была «Назад», которая по интуиции
  // должна была вернуть на Главную. Теперь вкладка ведет туда, куда написано.
  // Данные при этом не теряются: черновик НОВОЙ тренировки живет в хранилище
  // черновика (lib/draftStore.js) и восстановится при повторном входе, а выход из правки
  // существующей ведет себя ровно как кнопка «← Назад» рядом.
  useEffect(() => onReselect((t) => {
    if (t !== 'history') return
    setSelected(null)
    setFromRhythm(false)
    setCalendarReturn(null)
    setFinishResult(null)
  }), [])

  // Сообщаем App, занят ли хаб собственным под-видом (тогда плавающая «+» прячется:
  // в композере она не нужна, а над баром экспорта/«Сохранить» — просто мешает).
  // На размонтировании гасим флаг, чтобы кнопка вернулась на других вкладках.
  // Список шаблонов — не «занят» (там нечего терять), редактор шаблона и выбор шаблонов на
  // скачивание (бар экспорта, fb_d9f26797) — заняты.
  const [tplEditing, setTplEditing] = useState(false)
  const [tplSelecting, setTplSelecting] = useState(false)
  const tplList = selected === 'templates' && !tplEditing
  useEffect(() => {
    onBusyChange?.((selected !== null && !tplList) || selectMode || (tplList && tplSelecting) || finishResult !== null)
    return () => onBusyChange?.(false)
  }, [selected, tplList, tplSelecting, selectMode, finishResult, onBusyChange])
  // Намерение openNew — уже «композер открыт» (fb_f3c1f386, fb_1d9aa1e3): эффект интента гасит его в той
  // же пачке, где этот эффект еще видит старый selected = null. Без «|| openNew» App получал кадр
  // «Тренировки активны, композера нет», и точка меню успевала уехать к «Тренировкам».
  useEffect(() => {
    onNewChange?.(selected === 'new' || !!openNew)
    return () => onNewChange?.(false)
  }, [selected, openNew, onNewChange])
  useEffect(() => {
    onCalmChange?.(tplList)
    return () => onCalmChange?.(false)
  }, [tplList, onCalmChange])

  function handleSaved(result) {
    setSelected(null)
    setFromRhythm(false)
    setCalendarReturn(null)
    setFinishResult(result)
    setFinishTemplate({ status: 'idle', message: null })
  }

  function openFinishProgress(exerciseId) {
    setFinishResult(null)
    onOpenProgress?.(exerciseId)
  }

  function openFinishBadge(id) {
    setFinishResult(null)
    onOpenBadge?.(id)
  }

  async function createFinishTemplate() {
    const workout = finishResult?.workout
    if (!workout || finishTemplate.status === 'busy' || finishTemplate.status === 'done') return
    const name = defaultTemplateName(workout.performed_at)
    setFinishTemplate({ status: 'busy', message: null })
    try {
      const exercises = templateExercisesFromWorkout(workout.entries)
      if (!exercises.length) throw new Error('В тренировке нет упражнений с подходами.')
      await saveTemplate({
        user_id: user.id,
        name,
        exercises,
        is_public: false,
      })
      if (navigator.onLine) syncNow(user.id)
      vibrate(HAPTIC.success)
      setFinishTemplate({ status: 'done', message: `Шаблон «${name}» создан` })
    } catch (error) {
      setFinishTemplate({
        status: 'error',
        message: 'Не удалось создать шаблон: ' + (error?.message ?? error),
      })
    }
  }

  // Вход в редактор/деталь и возврат к списку должны начинаться с верха страницы.
  // Скроллится не окно, а внешняя .content (overflow-y:auto, см. App.jsx/index.css);
  // при смене под-вида внутри хаба ее позиция не сбрасывалась — после «Сохранить»
  // (кнопка внизу редактора) пользователь возвращался к списку, прокрученному вниз.
  // На десктопе (master-detail) список остается на месте — прыжок к верху не нужен.
  // Возврат к списку — на то место, где его оставили (UI-ревью 23.10, как в Шаблонах): позицию
  // списка запоминаем по прокрутке, пока он открыт, — после смены вида .content уже другой высоты.
  const listTop = useRef(0)
  useEffect(() => {
    const box = contentRef?.current ?? document.querySelector('.content')
    if (isDesktop || selected !== null || !box) return undefined
    const keep = () => { listTop.current = box.scrollTop }
    box.addEventListener('scroll', keep, { passive: true })
    return () => box.removeEventListener('scroll', keep)
  }, [selected, isDesktop, contentRef])
  useEffect(() => {
    if (!isDesktop) return settleScroll(contentRef?.current ?? document.querySelector('.content'), selected === null ? listTop.current : 0)
  }, [selected, isDesktop, contentRef])

  // Свайп назад из открытой тренировки (v8.4.0) — как у вложенных экранов и Настроек
  // профиля: карточка едет за пальцем, под ней виден список (подложка .nav-underlay),
  // довел — тот же closeSelected, что у «‹». Только мобайл и только тренировка
  // (у Шаблонов свой жест в TemplatesScreen: редактор → список → хаб, 16.10). Подложка
  // рендерится лишь при включенном жесте: на десктопе и вне iOS-PWA DOM прежний.
  const detailRef = useRef(null)
  const swipeOn = edgeSwipeOn && !isDesktop && selected !== null && selected !== 'templates'
  useEdgeSwipeBack(contentRef, detailRef, closeSelected, swipeOn)

  // Список тренировок + управление (кнопки, фильтр, экспорт). Переиспользуется
  // и на мобиле (одна колонка), и на десктопе (левая колонка master-detail).
  // Заголовок хаба + иконка календаря справа (как «поиск по дате» в мессенджерах).
  function renderHead() {
    return (
      <div className="screen-head history-screen-head">
        <h2 className="screen-title tab-title">Мои тренировки</h2>
        {list.length > 0 && (
          <div className="history-tools"><button className="back-btn" aria-label="Поиск" title="Поиск по упражнению" aria-expanded={searchOpen} onClick={() => { setSearchOpen(!searchOpen); setQuery('') }}><Icon name="search" size={20} /></button>
          <button className="back-btn" aria-label="Календарь тренировок" onClick={() => setCalendar({ date: null })}>
            <Icon name="calendar" size={20} />
          </button></div>
        )}
      </div>
    )
  }

  function renderCalendar() {
    if (!calendar) return null
    return (
      <WorkoutCalendar
        workouts={shown}
        filter={filter}
        initialDate={calendar.date}
        monthOnly={calendar.monthOnly}
        onMonthChange={calendar.monthOnly ? setMonthFilter : undefined}
        onDismiss={() => {
          setCalendar(false)
          backFromRhythmOr(() => {})
        }}
        onOpen={(id, day) => {
          setCalendar(false)
          setCalendarReturn({ date: day ?? calendar.date })
          setSelected(id)
        }}
      />
    )
  }

  function renderList() {
    return (
      <>
        {/* Новая тренировка: на мобиле — «+» по центру меню, на десктопе (v6.2.3) —
            «+ Новая тренировка» в боковой колонке (App.jsx). Своя кнопка хаба убрана,
            чтобы не дублировать. */}

        {searchOpen && <input className="search history-search" type="search" autoFocus={selected === null} aria-label="Поиск по упражнению" placeholder="Название упражнения" value={query} onChange={e => setQuery(e.target.value)} />}
        <div className="menu-group tpl-link">
          {selected === null && !selectMode && <NextWorkoutPlan key={user.id} userId={user.id} workouts={list} onStart={openCopied} />}
          {!selectMode && <MenuRow icon="template" title="Шаблоны" onClick={() => setSelected('templates')} />}
          {!loading && list.length > 0 && (
            <MenuRow icon="download" title="Экспорт тренировок" kind="action" disabled={selectMode} onClick={toggleSelectMode} />
          )}
        </div>

        {loading && <CardsSkeleton cards={4} />}

        {/* Пустой список — единственный экран, где призыв к действию обязан быть
            ЯВНЫМ: на мобиле вход в композер дает только плавающая «+», и новичок
            ее не связывает с «записать тренировку». Кнопка ведет туда же, что и
            FAB, и на десктопе дублирует «+ Добавить тренировку» сверху — но там
            список пуст, лишней она не выглядит. */}
        {!loading && list.length === 0 && (
          <div className="empty-cta">
            <p className="muted empty">Пока нет записанных тренировок.</p>
            <button className="btn primary full" onClick={() => setSelected('new')}>
              + Записать тренировку
            </button>
          </div>
        )}

        {monthFilter && <div className="history-month-filter"><button type="button" className="chip active" onClick={() => setMonthFilter(null)}>{new Date(`${monthFilter}-01T12:00:00`).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })} · Сбросить</button></div>}
        {groups.length > 0 && (
          <div className="chips tag-filter">
            <button
              className={filter === null ? 'chip active' : 'chip'} aria-pressed={filter === null}
              onClick={() => setFilter(null)}
            >
              все
            </button>
            {groups.map((g) => (
              <button
                key={g}
                className={filter === g ? 'chip active' : 'chip'} aria-pressed={filter === g}
                onClick={() => setFilter(filter === g ? null : g)}
              >
                {g}
              </button>
            ))}
          </div>
        )}

        {!loading && list.length > 0 && shown.length === 0 && (
          <div className="empty"><p className="muted">{monthFilter ? 'За ' + new Date(monthFilter + '-01T12:00:00').toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' }) + ' нет тренировок' : 'Нет тренировок'}{filter && ' с группой «' + filter + '»'}{term && ' по запросу «' + query.trim() + '»'}.</p>
            <button className="btn btn--sm" onClick={() => { setMonthFilter(null); setFilter(null); setQuery('') }}>Сбросить фильтры</button></div>
        )}

        {shown.map((w) => {
          const { exCount, setCount } = summarize(w)
          const unsynced = Boolean(w._dirty)
          const startTime = workoutStartTime(w.performed_at)
          const isOpen = !selectMode && selected === w.id
          return (
            <button
              key={w.id}
              className={
                'card history-card history-tap'
                + (selectMode && picked.has(w.id) ? ' picked' : '')
                + (isOpen ? ' open' : '')
              }
              onClick={() => (selectMode ? togglePick(w.id) : setSelected(w.id))}
              aria-pressed={selectMode ? picked.has(w.id) : undefined} /* отметка «выбрано» озвучивается (UI-ревью 23.10) */
            >
              <div className="history-head">
                <div>
                  <div className="history-date">
                    {fmtCardDate(w.performed_at)}
                    {startTime && ` · ${startTime}`}
                    {unsynced && <span className="dot-unsynced" title="Ждет синхронизации">●</span>}
                  </div>
                  <div className="muted history-sub">
                    {exCount} упр. · {setCount} подх.
                  </div>
                </div>
                {selectMode ? (
                  <span className={'history-check' + (picked.has(w.id) ? ' on' : '')} aria-hidden="true">
                    {picked.has(w.id) && <CheckIcon size={16} strokeWidth={3} />}
                  </span>
                ) : (
                  <Chevron className="history-chevron" />
                )}
              </div>

              <MuscleTags entries={w.entries} />

              <ul className="history-list">
                {(w.entries ?? []).filter(e => !term || normalizeName(e.exercise?.name).includes(term)).map((e, i) => (
                  <li key={e.exercise_id ?? e.exercise?.id ?? i} className="history-ex">
                    <span className="history-ex-name"><PhaseTag entry={e} />{e.exercise?.name ?? '—'}</span>
                    <span className="history-ex-sets">
                      <SetsCells metric={exerciseMetric(e.exercise)} sets={e.sets} />
                    </span>
                  </li>
                ))}
              </ul>
            </button>
          )
        })}

        {/* В режиме выбора бар над таббаром. «Все» — по отфильтрованному shown. */}
        <ExportBar
          selectMode={selectMode}
          count={picked.size}
          label="Экспорт тренировок"
          canShow={false}
          onToggleMode={toggleSelectMode}
          onPickAll={() => pickAll(shown)}
          onExport={() => exportPicked(list)}
        />
      </>
    )
  }

  // Шаблоны — отдельный полноэкранный поток (и на мобиле, и на десктопе).
  if (selected === 'templates') {
    const tplSwipe = edgeSwipeOn && !isDesktop
    return (
      <TemplatesScreen user={user} onBack={() => setSelected(null)} contentRef={contentRef} swipeOn={tplSwipe}
        onEditingChange={setTplEditing} onSelectModeChange={setTplSelecting}
        underlay={tplSwipe ? <div className="screen">{renderHead()}{renderList()}</div> : null} />
    )
  }

  // Мобайл: прежнее поведение — деталь/композер открывается вместо списка.
  if (!isDesktop) {
    if (selected !== null) {
      const detail = (
        <WorkoutScreen
          key={selected}
          user={user}
          workoutId={selected === 'new' ? null : selected}
          onBack={closeSelected}
          onSaved={handleSaved}
          onCopy={openCopied}
        />
      )
      // Обертка одна и та же при любом swipeOn: он гаснет, пока сверху открыт вложенный
      // роут (колокольчик), и смена родителя размонтировала бы WorkoutScreen — терялись
      // раскрытая карточка, undo, лист отдыха (UI-ревью 23.10). Подложка — только при жесте.
      return (
        <div className="nav-stack">
          {swipeOn && (
            <div key="underlay" className="nav-layer nav-underlay" inert aria-hidden="true" data-scroll-top={listTop.current}>
              <div className="screen">
                {renderHead()}
                {renderList()}
              </div>
            </div>
          )}
          <div key="detail" className="nav-layer nav-current" ref={detailRef}>{detail}</div>
        </div>
      )
    }

    return (
      <>
        <div className="screen">
          {renderHead()}
          {renderList()}
        </div>
        {renderCalendar()}
        {finishResult && (
          <WorkoutFinishSheet
            workout={finishResult.workout}
            events={finishResult.events}
            onDone={() => setFinishResult(null)}
            onOpenProgress={openFinishProgress}
            onOpenBadge={openFinishBadge}
            onCreateTemplate={createFinishTemplate}
            templateStatus={finishTemplate.status}
            templateMessage={finishTemplate.message}
          />
        )}
      </>
    )
  }

  // Десктоп: master-detail — список слева (липкий), редактор/деталь справа.
  return (
    <div className="md-screen">
      <div className="md-layout">
        <div className="md-list-col">
          {renderHead()}
          {renderList()}
          {renderCalendar()}
        </div>
        <div className="md-detail-col">
          {selected === null ? (
            <div className="md-empty">
              <span className="md-empty-ico" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor"
                  strokeWidth="2" strokeLinecap="round"><path d="M1.5 12h21" /><rect x="3" y="8.5" width="2.6" height="7" rx="1" fill="currentColor" stroke="none" /><rect x="6.4" y="6" width="3" height="12" rx="1.2" fill="currentColor" stroke="none" /><rect x="14.6" y="6" width="3" height="12" rx="1.2" fill="currentColor" stroke="none" /><rect x="18.4" y="8.5" width="2.6" height="7" rx="1" fill="currentColor" stroke="none" /></svg>
              </span>
              <p>Выбери тренировку в списке, чтобы посмотреть и отредактировать ее,
                 или начни новую кнопкой «+ Новая тренировка» слева.</p>
            </div>
          ) : (
            <WorkoutScreen
              key={selected}
              user={user}
              workoutId={selected === 'new' ? null : selected}
              onBack={closeSelected}
              onSaved={handleSaved}
              onCopy={openCopied}
            />
          )}
        </div>
      </div>
      {finishResult && (
        <WorkoutFinishSheet
          workout={finishResult.workout}
          events={finishResult.events}
          onDone={() => setFinishResult(null)}
          onOpenProgress={openFinishProgress}
          onOpenBadge={openFinishBadge}
          onCreateTemplate={createFinishTemplate}
          templateStatus={finishTemplate.status}
          templateMessage={finishTemplate.message}
        />
      )}
    </div>
  )
}
