import { settleScroll } from '../lib/scrollBox.js'
import Chevron from '../components/ui/Chevron.jsx'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { fmtHomeTitle } from '../lib/dates.js'
import { useLiveQuery } from 'dexie-react-hooks'
import { getHomeData, dismissMonthlySummary, markMonthlySummaryOpened, markBadgeHintSeen } from '../db/insights.js'
import { getWorkouts } from '../db/repo.js'
import { fmtDaysAgo } from '../lib/homeSummary.js'
import { fmtMetricValue, fmtNum } from '../lib/metric.js'
import { plural } from '../lib/plural.js'
import { tagSlug, GROUP_ORDER } from '../lib/dayTags.js'
import { recoveryLead, readinessStatus } from '../lib/freshness.js'
import { labelOf, majorOf } from '../lib/muscles.js'
import { leadTarget, leadSince, cardioLine } from '../lib/recoveryText.js'
import { rhythmChart, fmtAvg, avgWord, mondayLabel } from '../lib/rhythmChart.js'
import { useRevealFocus } from '../hooks/useRevealFocus.js'
import { useLongPress } from '../hooks/useLongPress.js'
import CardsSkeleton from '../components/ui/CardsSkeleton.jsx'
import EmptyHint from '../components/ui/EmptyHint.jsx'
import MenuRow from '../components/ui/MenuRow.jsx'
import { monthOf, shiftMonth } from '../lib/calendar.js'
import { monthKey, monthLabel } from '../lib/monthlySummary.js'
import MonthlySummary from '../components/progress/MonthlySummary.jsx'
import '../components/progress/MonthlySummary.css'

function ProgressPeriod({ dates }) {
  const [start, end] = dates
  const shortDate = (date) => `${date.slice(8)}.${date.slice(5, 7)}`
  return <><time dateTime={start}>{shortDate(start)}</time>–<time dateTime={end}>{shortDate(end)}</time></>
}

// Полоска свежести в тизере — в каноническом порядке групп (стабильно), не по
// приоритету «пора». Группы вне канона уезжают в конец.
const canonIdx = (g) => {
  const i = GROUP_ORDER.indexOf(g)
  return i === -1 ? 99 : i
}

// Подсказка к цвету полоски (ось восстановления, та же, что у подписи).
// Сколько групп «В прошлый раз» показать в строке, остальные — «+N» (аудит 16.10).
const TAGS_SHOWN = 2

function LastWorkoutTags({ tags }) {
  const rowRef = useRef(null)
  const [shown, setShown] = useState(TAGS_SHOWN)
  const [expanded, setExpanded] = useState(false)
  const { bind, wasLong } = useLongPress(() => setExpanded(true), { onEnd: () => setExpanded(false) })
  useLayoutEffect(() => {
    const row = rowRef.current
    const label = row.querySelector('.home-tags-lab')
    const chips = [...row.querySelectorAll('[data-muscle-chip]')]
    const counters = [...row.querySelectorAll('[data-counter]')]
    function measure() {
      if (!row.clientWidth) return
      const gap = parseFloat(getComputedStyle(row).columnGap) || 0
      const available = row.clientWidth - label.getBoundingClientRect().width - (parseFloat(getComputedStyle(label).marginRight) || 0)
      const widths = chips.map(chip => chip.getBoundingClientRect().width + gap)
      let used = widths.reduce((total, width) => total + width, 0)
      let count = widths.length
      while (count && used + (count < tags.length ? counters[count].getBoundingClientRect().width + gap : 0) > available) {
        used -= widths[--count]
      }
      setShown(count)
    }
    measure()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    for (const node of [row, label, ...counters, ...chips]) observer?.observe(node)
    window.addEventListener('resize', measure)
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure) }
  }, [tags])
  const extra = Math.max(0, tags.length - shown)
  return (
    <div className="home-tags" ref={rowRef}>
      <span className="home-tags-lab">В прошлый раз:</span>
      {Array.from({ length: Math.min(TAGS_SHOWN + 1, tags.length) }, (_, i) => (
        <span key={i} aria-hidden="true" data-counter="" className="home-tags-more home-tags-measure">
          <span className="day-tag">+{tags.length - i}</span>
        </span>
      ))}
      {tags.slice(0, TAGS_SHOWN).map((s, index) => (
        <span key={s} data-muscle-chip="" aria-hidden={index >= shown || undefined}
          className={`day-tag tag-${tagSlug(majorOf(s) ?? s)}${index >= shown ? ' home-tags-measure' : ''}`}>{labelOf(s)}</span>
      ))}
      {extra > 0 && (
        <button type="button" className="home-tags-more" aria-label="Все мышцы прошлой тренировки"
          aria-expanded={expanded} {...bind()} onBlur={() => setExpanded(false)}
          onKeyDown={(e) => { if (e.key === 'Escape') setExpanded(false) }}
          onClick={() => { if (!wasLong()) setExpanded((open) => !open) }}>
          <span className="day-tag">+{extra}</span>
        </button>
      )}
      {expanded && extra > 0 && <div className="home-tags-bubble" role="status">{tags.map(labelOf).join(', ')}</div>}
    </div>
  )
}
const STATE_HINT = { ready: 'можно тренировать', almost: 'почти восстановилась', resting: 'дай отдых', stale: 'давно не тренировал(а)' }

const localDate = (ymd) => new Date(`${ymd}T12:00:00`)
const shortMonth = (date) => new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
}).formatToParts(date).find((part) => part.type === 'month')?.value.replace('.', '') ?? ''

function weekRange(week) {
  const start = localDate(week.start)
  const end = localDate(week.end)
  const startDay = start.getDate()
  const endDay = end.getDate()
  const endMonth = shortMonth(end)
  if (start.getMonth() === end.getMonth()) return `${startDay}–${endDay} ${endMonth}`
  const startMonth = shortMonth(start)
  return `${startDay} ${startMonth} – ${endDay} ${endMonth}`
}

const weeksWord = (n) => plural(n, 'неделю', 'недели', 'недель')
const workoutCount = (n) => `${n} ${plural(n, 'тренировка', 'тренировки', 'тренировок')}`
const dayLabel = (ymd) => localDate(ymd).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })

// Главный экран — «5 секунд после открытия» (виш BACKLOG «Домашняя сводка»).
// Персональная сводка + авто-инсайты. Все из локальной базы (офлайн-доступно),
// живо обновляется через useLiveQuery. Дефолт-вкладка при входе (см. App.jsx).
//
// Пропсы: user, onNavigate(tab), onNewWorkout() — прямой вход в композер новой
// тренировки (минуя список хаба), общий с «+» в нижнем меню.
// Что появится на Главной после первой тренировки (пустое состояние, v6.15.0).
const HOME_EMPTY_ITEMS = [
  { e: '🔥', t: 'Серия недель и прогресс по упражнениям' },
  { e: '🔋', t: 'Какие мышцы восстановились, а какие пора нагрузить' },
  { e: '🏆', t: 'Рекорды и выводы по твоим тренировкам' },
]

export default function HomeScreen({ user, onNavigate, onNewWorkout, onOpenProgress, onBrowseProgress, onOpenBadge, onOpenCalendar, onMonthlyWorkouts, monthlyAutoBlocked = false, onMonthlyBusyChange, focusRhythm = false, onFocusRhythmConsumed }) {
  const [monthlyOpen, setMonthlyOpen] = useState(false)
  const [monthlyHidden, setMonthlyHidden] = useState(null)
  const [monthlyError, setMonthlyError] = useState(false)
  const reportMonth = shiftMonth(monthOf(new Date()), -1)
  const reportKey = monthKey(reportMonth)
  const monthlyWorkouts = useLiveQuery(() => monthlyOpen ? getWorkouts(user.id) : undefined, [user.id, monthlyOpen])
  async function closeMonthly() {
    try {
      await dismissMonthlySummary(user.id, reportKey)
      setMonthlyHidden(reportKey)
      setMonthlyOpen(false)
      setMonthlyError(false)
      return true
    } catch { setMonthlyError(true); return false }
  }
  const [openWeek, setOpenWeek] = useState(null)
  const [rhHelp, setRhHelp] = useState(false) // пояснение к Ритму свернуто (v6.5.1)
  const openWeekRef = useRevealFocus(openWeek)
  // Одно чтение истории на все три блока Главной (сводка/инсайты/свежесть): раньше
  // было три отдельных useLiveQuery, каждый сканировал всю историю заново.
  const home = useLiveQuery(() => getHomeData(user.id, { max: 3 }), [user.id])
  const loading = home === undefined
  const summary = home?.summary
  const [progressOpen, setProgressOpen] = useState(false)
  const progressRef = useRevealFocus(progressOpen)
  const insights = home?.insights ?? []
  const freshness = home?.freshness
  const autoAttempt = useRef(null)
  useEffect(() => {
    onMonthlyBusyChange?.(monthlyOpen)
    return () => onMonthlyBusyChange?.(false)
  }, [monthlyOpen, onMonthlyBusyChange])
  useEffect(() => {
    if (!summary?.hasData || monthlyAutoBlocked || monthlyOpen || monthlyHidden === reportKey || home?.monthlyDismissed === reportKey || home?.monthlyOpened === reportKey || autoAttempt.current === reportKey) return
    const timer = setTimeout(() => {
      autoAttempt.current = reportKey
      setMonthlyOpen(true)
      markMonthlySummaryOpened(user.id, reportKey).catch(() => {})
    }, 300)
    return () => clearTimeout(timer)
  }, [summary?.hasData, monthlyAutoBlocked, monthlyOpen, monthlyHidden, reportKey, home?.monthlyDismissed, home?.monthlyOpened, user.id])

  // Вернулись из календаря/тренировки, открытых из Ритма (v6.3.5): докручиваем к Ритму.
  // Ждем загрузки данных — до нее блока нет; после прокрутки гасим интент у App.
  const rhythmRef = useRef(null)
  useEffect(() => {
    if (!focusRhythm || loading) return
    // Через settleScroll, а не scrollIntoView (UI-ревью 23.10): на iPhone голая прокрутка во время
    // инерции игнорируется — Главная открывалась не у Ритма.
    const el = rhythmRef.current
    const box = el?.closest?.('.content')
    if (el && box) settleScroll(box, el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop)
    else el?.scrollIntoView?.({ block: 'start' })
    onFocusRhythmConsumed?.()
  }, [focusRhythm, loading, onFocusRhythmConsumed])

  if (loading) {
    return (
      <div className="screen home">
        <h2 className="screen-title tab-title">{fmtHomeTitle()}</h2>
        <CardsSkeleton cards={3} />
      </div>
    )
  }

  if (!summary.hasData) {
    return (
      <div className="screen home">
        <h2 className="screen-title tab-title">{fmtHomeTitle()}</h2>
        <EmptyHint
          emoji="💪"
          title="Начни с первой тренировки"
          items={HOME_EMPTY_ITEMS}
        >
          Запиши ее прямо в зале — после нее здесь появятся:
        </EmptyHint>
        <button className="btn primary home-cta" onClick={() => onNewWorkout?.()}>
          {user?.emailLogin ? 'Записать первую тренировку' : '+ Записать тренировку'}
        </button>
      </div>
    )
  }

  const lw = summary.lastWorkout
  const rhythm = summary.rhythm ?? []
  const chart = rhythmChart(rhythm)
  const openW = rhythm.find((w) => w.key === openWeek) ?? null
  const openDays = openW ? openW.days.filter((d) => d.count > 0) : []

  // Тизер свежести: полоска групп (канонический порядок) + подпись. Карточка
  // называется «Восстановление по группам» → и цвет полоски, и подпись читают ОДНУ
  // ось — `state` (порог восстановления), а не давность `bucket` (иначе «все красное,
  // но все восстановились»). Про давность говорит только ветка «пора проработать».
  const rec = freshness?.recovery ?? []
  const strip = [...rec].sort((a, b) => canonIdx(a.group) - canonIdx(b.group))
  // «Все отдохнуло» — по оси восстановления (fb_9376ae43): группа, которую давно не тренировали
  // («давно», синяя), тоже отдохнула — полоска с одной синей ничего не добавляет к подсказке
  // «Пора проработать …» ниже. Раньше синяя держала полоску развернутой.
  const allReady = strip.length > 0 && strip.every((f) => f.state === 'ready')
  const lead = recoveryLead(rec)
  const cardioDays = freshness?.cardio ?? null // v7.5.6: кардио — отдельной строкой, не «мышцей»

  // Порядок блоков (редизайн v6, этап 3; отзывы друзей): действие → серия и цифры →
  // готовность мышц и ближайшая цель ВВЕРХУ → ритм → наблюдения → рекорд.
  return (
    <div className="screen home">
      <h2 className="screen-title tab-title">{fmtHomeTitle()}</h2>
      {summary?.hasData && home?.monthlyDismissed !== reportKey && monthlyHidden !== reportKey && <button type="button" className="card monthly-teaser" onClick={() => setMonthlyOpen(true)}>
        <span className="muted">Твой месяц в цифрах</span>
        <strong>{monthLabel(reportMonth)} <span aria-hidden="true">→</span></strong>
      </button>}
      {monthlyOpen && <MonthlySummary workouts={Array.isArray(monthlyWorkouts) ? monthlyWorkouts : []} loading={monthlyWorkouts === undefined} month={reportMonth} onDismiss={closeMonthly} error={monthlyError}
        onOpenWorkouts={async () => { if (await closeMonthly()) onMonthlyWorkouts?.(reportKey) }} />}

      {/* Главное действие. Дублирует «+» меню намеренно: на Главной это первое, что
          ищет глаз, и сразу видно, как давно была прошлая тренировка. */}
      <button className="home-go" onClick={() => onNewWorkout?.()}>
        <span className="home-go-txt">
          <b>Начать тренировку</b>
          <span>последняя — {lw ? fmtDaysAgo(lw.daysAgo) : '—'}</span>
        </span>
        <span className="home-go-ico" aria-hidden="true">+</span>
      </button>
      {lw?.tags?.length > 0 && <LastWorkoutTags tags={lw.tags} />}

      {/* Два блока: серия недель и цифры месяца. */}
      <div className="home-blocks">
        <div className="home-block" aria-label={`Серия: ${summary.streak} ${plural(summary.streak, 'неделя', 'недели', 'недель')} подряд`}>
          <div className="home-block-k">Серия</div>
          <div className="home-block-n">{summary.streak}<span className="u"> нед.</span></div>
        </div>
        <div className="home-block">
          <div className="home-block-k">За 30 дней</div>
          <div className="home-block-n">{summary.workouts30}<span className="u"> {plural(summary.workouts30, 'тренировка', 'тренировки', 'тренировок')}</span></div>
        </div>
      </div>

      <WeeklyProgress weekly={summary.weekly} onBrowse={onBrowseProgress} />

      {(summary.progress?.total > 0 || home.badgeHint) && (
        <div className="menu-group home-exercise-progress" ref={progressRef}>
          {summary.progress?.total > 0 && <MenuRow icon="trend" kind="expand" open={progressOpen} onClick={() => setProgressOpen((open) => !open)}
            title={`Прогресс в ${summary.progress.improved.length} из ${summary.progress.total} упр.`}
            sub="Лучший рабочий подход за каждый период" />}
          {summary.progress?.total > 0 && progressOpen && (summary.progress.improved.length > 0 ? (
            <div className="home-exercise-progress-content">
              <table className="home-exercise-progress-table">
                <thead><tr>
                  <th scope="col">Упражнение</th>
                  <th scope="col"><ProgressPeriod dates={summary.progress.previous} /></th>
                  <th scope="col"><ProgressPeriod dates={summary.progress.latest} /></th>
                </tr></thead>
                <tbody>
                  {summary.progress.improved.map(({ id, name, metric, before, after }) => (
                    <tr key={id}>
                      <th scope="row">
                        {onOpenProgress ? <button type="button" onClick={() => onOpenProgress(id)}>{name}</button> : name}
                      </th>
                      <td>{fmtMetricValue(metric, before)}</td>
                      <td><strong>{fmtMetricValue(metric, after)}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="home-exercise-progress-content muted">Лучшие результаты пока не выросли.</p>)}
          {home.badgeHint && <MenuRow icon="trophy" title={`До значка «${home.badgeHint.name}»`}
            sub={home.badgeHint.step} onClick={() => {
              markBadgeHintSeen(user.id, home.badgeHint.id).catch(() => {})
              onOpenBadge?.(home.badgeHint.id)
            }} />}
        </div>
      )}

      {/* готовность мышц — тизер, разворачивается в детальный экран */}
      {strip.length > 0 && (
        <section className="sec">
          <p className="sec-title">Восстановление</p>
          <button className="fr-teaser" onClick={() => onNavigate?.('freshness')}>
            <div className="fr-teaser-head">
              <span className="fr-teaser-lab">{allReady ? 'Все группы готовы к нагрузке' : 'Готовы к нагрузке'}</span>
              <span className="go">Подробнее <Chevron inline size={16} /></span>
            </div>
            {/* Все полоски зеленые — они ничего не говорят (аудит 16.10): только подсказка ниже. */}
            {!allReady && <div className="fr-strip">
              {strip.map((f) => (
                <div className="fr-strip-cell" key={f.group}>
                  <span
                    className={`fr-bar st-${readinessStatus(f)}`}
                    aria-hidden="true"
                    title={STATE_HINT[readinessStatus(f)]}
                  />
                  <span className="fr-strip-lab">{f.group}</span>
                </div>
              ))}
            </div>}
            {lead?.kind === 'target' ? (
              <div className="fr-lead">
                <span className="em" aria-hidden="true">🎯</span>
                <div className="fr-lead-body">
                  <div className="v">{leadTarget(lead.item.group)}</div>
                  <div className="k">{leadSince(lead.item.daysSince)}</div>
                </div>
              </div>
            ) : lead?.kind === 'resting' ? (
              <div className="fr-lead">
                <span className="em" aria-hidden="true">😴</span>
                <div className="fr-lead-body">
                  <div className="v">Мышцы восстанавливаются</div>
                  <div className="k">
                    еще отдыхают: {lead.items.map((f) => f.group).join(', ')}
                  </div>
                </div>
              </div>
            ) : (
              <div className="fr-lead calm">
                <span className="em" aria-hidden="true">💪</span>
                <div className="fr-lead-body">
                  <div className="v">Мышцы свежие</div>
                  <div className="k">все тренированные группы восстановились</div>
                </div>
              </div>
            )}
            {cardioDays != null && <div className="fr-cardio"><span aria-hidden="true">🏃</span> {cardioLine(cardioDays)}</div>}
          </button>
        </section>
      )}

      {/* ближайшая цель */}
      {summary.nearestGoal && (
        <section className="sec">
          <p className="sec-title">Ближайшая цель</p>
          <div className="goal">
            <div className="goal-top">
              <span className="lbl">
                {summary.nearestGoal.name}:{' '}
                <b>
                  {fmtMetricValue(summary.nearestGoal.metric, summary.nearestGoal.target)}
                  {summary.nearestGoal.reps ? ` × ${summary.nearestGoal.reps}` : ''}
                </b>
              </span>
              <span className="pct">{summary.nearestGoal.pct}%</span>
            </div>
            <div className="bar"><i style={{ width: `${summary.nearestGoal.pct}%` }} /></div>
            <div className="goal-sub">
              {summary.nearestGoal.waitingForReps
                ? <>целевой вес взят · нужно ≥{summary.nearestGoal.reps} повт. в подходе</>
                : <>текущий: {fmtMetricValue(summary.nearestGoal.metric, summary.nearestGoal.current)} · осталось: {fmtMetricValue(summary.nearestGoal.metric, summary.nearestGoal.left)}</>}
            </div>
          </div>
        </section>
      )}

      {/* Ритм v2 (отзыв «непонятно»): столбик на неделю, число — над ним, понедельник —
          под ним, пунктир — среднее за завершенные недели. Тап по столбику раскрывает
          даты и группы этой недели под графиком. Высоты — CSS из чисел в переменных
          (--rh-n / --rh-max / --rh-avg), цвета — только токены. */}
      {rhythm.length > 0 && (
        <section className="sec" ref={rhythmRef}>
          <p className="sec-title">Ритм</p>
          <div className="rhythm-card">
            {/* Шапка: среднее в неделю, а если оно меньше одной или считать еще не
                из чего — честный итог за период (lib/rhythmChart.js, mode). */}
            <div className="rh-top">
              {chart.mode === 'avg' ? (
                <>
                  <span className="rh-avg-n">{fmtAvg(chart.avg)}</span>
                  <span className="rh-avg-l">
                    {avgWord(chart.avg)} в неделю
                    <br />в среднем
                  </span>
                </>
              ) : (
                <>
                  <span className="rh-avg-n">{chart.total}</span>
                  <span className="rh-avg-l">
                    {plural(chart.total, 'тренировка', 'тренировки', 'тренировок')}
                    <br />{chart.onlyCurrent ? 'на этой неделе' : `за ${chart.weeks} ${weeksWord(chart.weeks)}`}
                  </span>
                </>
              )}
            </div>
            <div
              className="rh-chart"
              style={{ '--rh-max': chart.max, '--rh-avg': chart.avg }}
            >
              {chart.mode === 'avg' && <span className="rh-avg-line" aria-hidden="true" />}
              {rhythm.map((week) => {
                const expanded = openWeek === week.key
                return (
                  <button
                    key={week.key}
                    className={[
                      'rh-col',
                      week.current ? 'current' : '',
                      week.count === 0 ? 'zero' : '',
                      expanded ? 'on' : '',
                    ].filter(Boolean).join(' ')}
                    style={{ '--rh-n': week.count }}
                    onClick={() => setOpenWeek(expanded ? null : week.key)}
                    aria-expanded={expanded}
                    aria-controls={`rhythm-detail-${week.key}`}
                    aria-label={`${weekRange(week)}: ${workoutCount(week.count)}`}
                  >
                    <span className="rh-num" aria-hidden="true">{week.count > 0 ? week.count : ''}</span>
                    <span className="rh-plot" aria-hidden="true"><span className="rh-bar" /></span>
                    <span className="rh-date" aria-hidden="true">{mondayLabel(week)}</span>
                  </button>
                )
              })}
            </div>
            {openW && (
              <div className="rhythm-detail" id={`rhythm-detail-${openW.key}`} ref={openWeekRef}>
                <div className="rhythm-detail-h">
                  {openW.current ? 'Эта неделя' : weekRange(openW)} · {workoutCount(openW.count)}
                </div>
                {openDays.length > 0 ? openDays.map((d) => {
                  const groups = [...new Set(d.tags.map(labelOf))]
                  return (
                    <div className="rhythm-session" key={d.day}>
                      <span><b>{dayLabel(d.day)}</b>{d.today ? ' · сегодня' : ''}</span>
                      <span>
                        {workoutCount(d.count)}
                        {groups.length > 0 ? ` · ${groups.join(', ')}` : ''}
                      </span>
                    </div>
                  )
                }) : (
                  <span className="rhythm-empty">На этой неделе тренировок не было</span>
                )}
              </div>
            )}
            {/* v6.5.1: пояснение свернуто — его читают один раз, а не каждый заход. */}
            <button
              type="button"
              className="rh-help"
              aria-expanded={rhHelp}
              aria-controls="rh-note"
              onClick={() => setRhHelp((v) => !v)}
            >
              <span aria-hidden="true">ⓘ</span> Как читать график
            </button>
            {rhHelp && (
              <p className="rh-note" id="rh-note">
                Один столбик — одна неделя: сверху число тренировок, снизу дата, с которой неделя
                началась.{chart.mode === 'avg' ? ' Пунктир — твое среднее.' : ''} Нажми
                на столбик, чтобы увидеть дни и мышцы.
              </p>
            )}
            {/* v6.3.0: ведет в календарь «Моих тренировок». Открыта неделя с
                тренировками — календарь сразу показывает ее последний день. */}
            <button
              className="rhythm-history"
              onClick={() => (onOpenCalendar ? onOpenCalendar(openDays.at(-1)?.day ?? null) : onNavigate?.('history'))}
            >
              Открыть в календаре <Chevron inline size={18} className="rhythm-history-chev" />
            </button>
          </div>
        </section>
      )}

      {/* инсайты — 2–3 авто-вывода */}
      {insights.length > 0 && (
        <section className="sec">
          <p className="sec-title">Наблюдения</p>
          <div className="ins-list">
            {insights.map((i) => {
              const content = (
                <>
                <span className="ins-emoji" aria-hidden="true">{i.emoji}</span>
                <span className="ins-text">{i.text}</span>
                </>
              )
              return i.kind === 'past-self' && i.exerciseId && onOpenProgress ? (
                <button
                  key={i.id}
                  className={`ins-card action ins-${i.tone}`}
                  onClick={() => onOpenProgress(i.exerciseId)}
                >
                  {content}
                  <Chevron size={20} className="go" />
                </button>
              ) : (
                <div key={i.id} className={`ins-card ins-${i.tone}`}>{content}</div>
              )
            })}
          </div>
        </section>
      )}

      {/* последний рекорд — только если его еще нет в «Наблюдениях» (v6.5.1):
          свежий рекорд там уже есть строкой «Новый рекорд: …», карточка повторяла его. */}
      {summary.latestPr && !insights.some((i) => i.kind === 'pr') && (
        <section className="sec">
          <p className="sec-title">Последний рекорд</p>
          <div className="home-row static">
            <span className="em" aria-hidden="true">🏆</span>
            <div className="home-row-body">
              <div className="v">{summary.latestPr.name}</div>
              <div className="k">{fmtMetricValue(summary.latestPr.metric, summary.latestPr.value)}</div>
            </div>
          </div>
        </section>
      )}
    </div>
  )
}

function WeeklyProgress({ weekly, onBrowse }) {
  const [tonnage, setTonnage] = useState(false)
  const rows = weekly?.rows ?? []
  function browse(exerciseId) {
    onBrowse?.({ exerciseId, tonnage, weekly: true })
  }
  return (
    <section className="weekly-progress">
      <div className="weekly-heading">
        <h3 className="sec-title">Прогресс</h3>
        {rows.length > 0 && <span><ProgressPeriod dates={[weekly.from, weekly.to]} /></span>}
      </div>
      <div className="card">
        {rows.length > 0 && <>
          <div className="seg" role="group" aria-label="Показатель">
            <button className={'seg-item' + (!tonnage ? ' on' : '')} aria-pressed={!tonnage} onClick={() => setTonnage(false)}>Лучший подход</button>
            <button className={'seg-item' + (tonnage ? ' on' : '')} aria-pressed={tonnage} onClick={() => setTonnage(true)}>Тоннаж</button>
          </div>
          <div className="weekly-caption">График за 4 недели · сравнение двух последних</div>
          {rows.slice(0, 3).map(row => {
            const values = tonnage ? row.loads : row.best
            const [before, after] = values.slice(-2)
            const pct = before && after ? Math.round((after / before - 1) * 100) : null
            const label = n => n == null ? '—' : fmtNum(Math.round(n * 100) / 100)
            const last = values.findLastIndex(v => v != null)
            const week = localDate(weekly.from)
            week.setDate(week.getDate() + last * 7)
            return <button key={row.id} className={'weekly-row' + (pct == null ? ' weekly-single' : '')} onClick={() => browse(row.id)}>
              <span><b>{row.name}</b>
                {pct == null ? <>
                  {last >= 0 && <small>{week.getDate()} {shortMonth(week)} · {label(values[last])} кг</small>}
                  <small>Нет сравнения</small>
                </> : <small>{label(before)} → {label(after)} кг</small>}
              </span>
              <Sparkline values={values} />
              {pct != null && <b className={pct > 0 ? 'up' : pct < 0 ? 'down' : ''}>{(pct > 0 ? '+' : '') + pct + '%'}</b>}
              <Chevron size={16} />
            </button>
          })}
        </>}
        <button className="weekly-all" onClick={() => browse(null)}>Все упражнения <Chevron inline size={16} /></button>
      </div>
    </section>
  )
}

function Sparkline({ values }) {
  const active = values.filter(Boolean)
  const low = Math.min(...active)
  const spread = Math.max(...active) - low
  const y = v => spread ? 26 - (v - low) / spread * 22 : 15
  return <svg aria-hidden="true" viewBox="0 0 64 30" width="64" height="30">
    {values.map((v, i) => v && <g key={i}>
      {values[i - 1] && <line x1={i * 20 - 18} y1={y(values[i - 1])} x2={i * 20 + 2} y2={y(v)} stroke="currentColor" strokeWidth="2.5" />}
      <circle cx={i * 20 + 2} cy={y(v)} r="2" fill="currentColor" />
    </g>)}
  </svg>
}
