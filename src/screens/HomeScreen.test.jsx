// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { dismissMonthlySummary, markBadgeHintSeen } from '../db/insights.js'
import { monthKey } from '../lib/monthlySummary.js'
import { monthOf, shiftMonth } from '../lib/calendar.js'
import { useLiveQuery } from 'dexie-react-hooks'
import { fmtHomeTitle } from '../lib/dates.js'
import HomeScreen from './HomeScreen.jsx'

vi.mock('dexie-react-hooks', () => ({ useLiveQuery: vi.fn() }))
vi.mock('../db/insights.js', () => ({ getHomeData: vi.fn(), dismissMonthlySummary: vi.fn().mockResolvedValue(undefined), markMonthlySummaryOpened: vi.fn().mockResolvedValue(undefined), markBadgeHintSeen: vi.fn().mockResolvedValue(undefined) }))

const user = { id: 'u1', name: 'Саня' }
const scrollIntoView = vi.fn()
const readyHome = {
  summary: {
    hasData: true,
    tonnage: { month: 1000, pct: 10 },
    lastWorkout: { daysAgo: 1, tags: [] },
    streak: 2,
    workouts30: 3,
    latestPr: null,
    nearestGoal: null,
    rhythm: Array.from({ length: 8 }, (_, i) => ({
      key: `2026-0${i + 1}-06`,
      start: i === 7 ? '2026-07-27' : `2026-0${i + 1}-06`,
      end: i === 7 ? '2026-08-02' : `2026-0${i + 1}-12`,
      current: i === 7,
      beforeFirst: i !== 7,
      count: i === 7 ? 1 : 0,
      days: Array.from({ length: 7 }, (_, d) => ({
        day: i === 7 ? `2026-07-${String(27 + d).padStart(2, '0')}` : `2026-0${i + 1}-${String(6 + d).padStart(2, '0')}`,
        count: i === 7 && d === 2 ? 1 : 0,
        tags: i === 7 && d === 2 ? ['chest_middle'] : [],
        today: i === 7 && d === 3,
        future: i === 7 && d > 3,
      })),
    })),
  },
  insights: [{
    id: 'past',
    kind: 'past-self',
    exerciseId: 'bench',
    emoji: '💪',
    tone: 'good',
    text: 'Жим лежа: 70 → 85 кг при 6 повт. — +21% за год',
  }],
  freshness: { recovery: [] },
}

describe('HomeScreen', () => {
  it('открывает конкретный значок из подсказки и запоминает просмотр', () => {
    const openBadge = vi.fn()
    vi.mocked(useLiveQuery).mockReturnValue({ ...readyHome,
      badgeHint: { id: 'signature_weeks', name: 'Коронный номер', step: 'Повтори упражнение ещё в одну неделю' },
    })
    render(<HomeScreen user={user} onOpenBadge={openBadge} monthlyAutoBlocked />)
    fireEvent.click(screen.getByRole('button', { name: /До значка «Коронный номер»/ }))
    expect(openBadge).toHaveBeenCalledWith('signature_weeks')
    expect(markBadgeHintSeen).toHaveBeenCalledWith(user.id, 'signature_weeks')
  })
  it('раскрывает сравнение лучших подходов на Главной', () => {
    const openProgress = vi.fn()
    vi.mocked(useLiveQuery).mockReturnValue({
      ...readyHome,
      summary: { ...readyHome.summary, progress: {
        total: 3, improved: [{ id: 'bench', name: 'Жим', metric: 'weight', before: 60, after: 65 }],
        previous: ['2026-09-15', '2026-10-14'], latest: ['2026-10-15', '2026-11-13'],
      } },
    })
    render(<HomeScreen user={user} onOpenProgress={openProgress} />)
    const row = screen.getByRole('button', { name: /Прогресс в 1 из 3 упр\./ })
    expect(row).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(row)
    expect(row).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('columnheader', { name: '15.09–14.10' })).toBeVisible()
    expect(screen.getByRole('columnheader', { name: '15.10–13.11' })).toBeVisible()
    expect(screen.getByRole('cell', { name: '60 кг' })).toBeVisible()
    expect(screen.getByRole('cell', { name: '65 кг' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Жим', exact: true }))
    expect(openProgress).toHaveBeenCalledWith('bench')
    fireEvent.click(row)
    expect(screen.queryByRole('cell', { name: '65 кг' })).toBeNull()
  })

  it('поясняет отсутствие роста при наличии сопоставимых тренировок', () => {
    vi.mocked(useLiveQuery).mockReturnValue({
      ...readyHome,
      summary: { ...readyHome.summary, progress: { total: 2, improved: [] } },
    })
    render(<HomeScreen user={user} />)
    fireEvent.click(screen.getByRole('button', { name: /Прогресс в 0 из 2 упр\./ }))
    expect(screen.getByText('Лучшие результаты пока не выросли.')).toBeVisible()
  })

  it('показывает одинаковый заголовок при загрузке и после нее', () => {
    vi.mocked(useLiveQuery).mockReturnValue(undefined)
    const { rerender } = render(<HomeScreen user={user} />)
    expect(screen.getByRole('heading', { name: fmtHomeTitle() })).toHaveClass('tab-title')
    vi.mocked(useLiveQuery).mockReturnValue(readyHome)
    rerender(<HomeScreen user={user} />)
    expect(screen.getByRole('heading', { name: fmtHomeTitle() })).toHaveClass('tab-title')
  })

  it('показывает теги прошлой тренировки, переход к графикам и цель по повторам', () => {
    const onNavigate = vi.fn()
    vi.mocked(useLiveQuery).mockReturnValue({
      ...readyHome,
      summary: {
        ...readyHome.summary,
        streak: 0,
        rhythm: [],
        tonnage: { month: 1000, pct: -10 },
        lastWorkout: { daysAgo: 0, tags: ['chest_middle', 'спина', 'ноги', 'пресс', 'плечи'] },
        nearestGoal: { name: 'Жим', metric: 'weight', target: 80, reps: 5, pct: 90, waitingForReps: true },
      },
      freshness: { recovery: [{ group: 'грудь', state: 'ready', bucket: 'fresh', daysSince: 3 }], cardio: 1 },
    })
    render(<HomeScreen user={user} onNavigate={onNavigate} />)
    expect(screen.getByText('середина груди')).toHaveClass('tag-chest')
    expect(screen.getByText('спина')).toHaveClass('tag-back')
    const more = screen.getByRole('button', { name: 'Все мышцы прошлой тренировки' })
    const row = more.closest('.home-tags')
    let width = 180
    Object.defineProperty(row, 'clientWidth', { get: () => width })
    for (const node of row.querySelectorAll('span')) {
      vi.spyOn(node, 'getBoundingClientRect').mockReturnValue({ width: node.matches('[data-muscle-chip]') ? 80 : 40 })
    }
    fireEvent(window, new Event('resize'))
    expect(more).toHaveTextContent('+4')
    width = 120
    fireEvent(window, new Event('resize'))
    expect(more).toHaveTextContent('+5')
    width = 320
    fireEvent(window, new Event('resize'))
    expect(more).toHaveTextContent('+3')
    fireEvent.click(more)
    expect(screen.getByRole('status')).toHaveTextContent('середина груди, спина, ноги, пресс, плечи')
    fireEvent.keyDown(more, { key: 'Escape' })
    expect(screen.queryByRole('status')).toBeNull()
    vi.useFakeTimers()
    try {
      fireEvent.pointerDown(more)
      act(() => vi.advanceTimersByTime(450))
      expect(more).toHaveAttribute('aria-expanded', 'true')
      fireEvent.pointerUp(more)
      fireEvent.click(more)
      expect(more).toHaveAttribute('aria-expanded', 'false')
    } finally {
      vi.useRealTimers()
    }
    expect(screen.getByRole('button', { name: 'Все упражнения' })).toBeInTheDocument()
    expect(screen.getByText(/целевой вес взят/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Все группы готовы к нагрузке/ }))
    expect(onNavigate).toHaveBeenCalledWith('freshness')
  })

  it('оставляет итоги открытыми при ошибке сохранения и позволяет повторить', async () => {
    vi.mocked(dismissMonthlySummary).mockRejectedValueOnce(new Error('offline'))
    vi.mocked(useLiveQuery).mockReturnValue(readyHome)
    render(<HomeScreen user={user} />)
    fireEvent.click(screen.getByRole('button', { name: /Твой месяц в цифрах/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Готово' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось сохранить')
    fireEvent.click(screen.getByRole('button', { name: 'Готово' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('открывает итоги автоматически после закрытия приветственных окон', async () => {
    vi.mocked(useLiveQuery).mockReturnValue(readyHome)
    const { rerender } = render(<HomeScreen user={user} monthlyAutoBlocked />)
    expect(screen.queryByRole('dialog', { name: 'Итоги месяца' })).toBeNull()
    rerender(<HomeScreen user={user} monthlyAutoBlocked={false} />)
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Итоги месяца' })).toBeInTheDocument())
  })
  it('не предлагает просмотренный месяц, но предлагает следующий отчет', () => {
    const closed = monthKey(shiftMonth(monthOf(new Date()), -1))
    vi.mocked(useLiveQuery).mockReturnValue({ ...readyHome, monthlyDismissed: closed })
    const { rerender } = render(<HomeScreen user={user} />)
    expect(screen.queryByRole('button', { name: /Твой месяц в цифрах/ })).toBeNull()
    vi.mocked(useLiveQuery).mockReturnValue({ ...readyHome, monthlyDismissed: '2020-01' })
    rerender(<HomeScreen user={user} />)
    expect(screen.getByRole('button', { name: /Твой месяц в цифрах/ })).toBeInTheDocument()
  })
  it('сохраняет закрытие и скрывает предложение сразу', async () => {
    vi.mocked(useLiveQuery).mockReturnValue(readyHome)
    render(<HomeScreen user={user} />)
    fireEvent.click(screen.getByRole('button', { name: /Твой месяц в цифрах/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Готово' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(dismissMonthlySummary).toHaveBeenCalledWith(user.id, monthKey(shiftMonth(monthOf(new Date()), -1)))
    expect(screen.queryByRole('button', { name: /Твой месяц в цифрах/ })).toBeNull()
  })
  it('сводка появляется только после первой тренировки и открывается отдельно', () => {
    const onNavigate = vi.fn()
    vi.mocked(useLiveQuery).mockReturnValue({ ...readyHome, summary: { ...readyHome.summary, hasData: false } })
    const { rerender } = render(<HomeScreen user={user} onNavigate={onNavigate} />)
    expect(screen.queryByRole('button', { name: /Твой месяц в цифрах/ })).toBeNull()
    vi.mocked(useLiveQuery).mockReturnValue(readyHome)
    rerender(<HomeScreen user={user} onNavigate={onNavigate} />)
    fireEvent.click(screen.getByRole('button', { name: /Твой месяц в цифрах/ }))
    expect(screen.getByRole('dialog', { name: 'Итоги месяца' })).toBeInTheDocument()
    expect(onNavigate).not.toHaveBeenCalled()
  })
  beforeEach(() => {
    vi.mocked(useLiveQuery).mockReset()
    scrollIntoView.mockReset()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    })
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: false })),
    })
  })

  it('показывает инсайт «себя прошлого» и ведет в Прогресс', () => {
    vi.mocked(useLiveQuery).mockReturnValue(readyHome)
    const onNavigate = vi.fn()
    const onOpenProgress = vi.fn()
    const onNewWorkout = vi.fn()
    render(<HomeScreen user={user} onNavigate={onNavigate} onOpenProgress={onOpenProgress} onNewWorkout={onNewWorkout} />)

    fireEvent.click(screen.getByRole('button', { name: /Начать тренировку/ }))
    expect(onNewWorkout).toHaveBeenCalledOnce()
    expect(screen.getByText('27.07')).toBeInTheDocument()
    expect(screen.queryByText('эта')).toBeNull()
    // 7 недель до первой тренировки не в счет — итог за эту неделю, не «0,1 в неделю»
    expect(screen.getByText(/на этой неделе/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Жим лежа: 70 → 85 кг при 6 повт. — +21% за год' }))
    expect(onOpenProgress).toHaveBeenCalledWith('bench')
    // Быстрые кнопки «Прогресс/Лента» убраны в v6.0.3 — это есть в нижнем меню.
    expect(screen.queryByRole('button', { name: 'Прогресс' })).toBeNull()
    const currentWeek = screen.getByRole('button', { name: /27 июл – 2 авг: 1 тренировка/ })
    fireEvent.click(currentWeek)
    expect(screen.getByText('29 июля')).toBeInTheDocument()
    expect(screen.getByText(/середина груди/)).toBeInTheDocument()
    expect(scrollIntoView).toHaveBeenCalledWith({
      behavior: 'smooth',
      block: 'center',
      inline: 'nearest',
    })
    fireEvent.click(screen.getByRole('button', { name: 'Открыть в календаре' }))
    expect(onNavigate).toHaveBeenCalledWith('history')
  })

  it('заголовок — сегодняшняя дата, а не приветствие; «Открыть в календаре» передает день недели', () => {
    vi.mocked(useLiveQuery).mockReturnValue(readyHome)
    const onOpenCalendar = vi.fn()
    render(<HomeScreen user={user} onOpenCalendar={onOpenCalendar} />)
    expect(screen.queryByText(/Привет/)).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: fmtHomeTitle() })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Открыть в календаре' }))
    expect(onOpenCalendar).toHaveBeenLastCalledWith(null)
    fireEvent.click(screen.getByRole('button', { name: /27 июл – 2 авг: 1 тренировка/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Открыть в календаре' }))
    expect(onOpenCalendar).toHaveBeenLastCalledWith('2026-07-29')
  })

  it('v6.5.1: тренировки в плитке — за 30 дней; пояснение Ритма по кнопке «Как читать график»', () => {
    vi.mocked(useLiveQuery).mockReturnValue(readyHome)
    render(<HomeScreen user={user} onNavigate={vi.fn()} />)
    expect(screen.getByText('За 30 дней').parentElement).toHaveTextContent('3 тренировки')
    expect(screen.queryByText(/Один столбик — одна неделя/)).toBeNull()
    const help = screen.getByRole('button', { name: /Как читать график/ })
    expect(help).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(help)
    expect(screen.getByText(/Один столбик — одна неделя/)).toBeInTheDocument()
  })

  it('v6.5.1: «Последний рекорд» не дублирует рекорд из «Наблюдений»', () => {
    const latestPr = { name: 'Жим стоя', metric: 'weight', value: 69 }
    const prInsight = { id: 'pr', kind: 'pr', emoji: '🏆', tone: 'good', text: 'Новый рекорд: Жим стоя — 69 кг (было 55 кг)' }
    vi.mocked(useLiveQuery).mockReturnValue({ ...readyHome, summary: { ...readyHome.summary, latestPr }, insights: [prInsight] })
    const { unmount } = render(<HomeScreen user={user} onNavigate={vi.fn()} />)
    expect(screen.queryByText('Последний рекорд')).toBeNull()
    unmount()
    vi.mocked(useLiveQuery).mockReturnValue({ ...readyHome, summary: { ...readyHome.summary, latestPr } })
    render(<HomeScreen user={user} onNavigate={vi.fn()} />)
    expect(screen.getByText('Последний рекорд')).toBeInTheDocument()
  })

  it('в пустом состоянии дает прямой вход в новую тренировку', () => {
    vi.mocked(useLiveQuery).mockReturnValue({
      summary: { hasData: false },
      insights: [],
      freshness: { recovery: [] },
    })
    const onNewWorkout = vi.fn()
    render(<HomeScreen user={user} onNewWorkout={onNewWorkout} />)

    expect(screen.getByText('Начни с первой тренировки')).toBeInTheDocument()
    expect(screen.getByText(/пора нагрузить/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '+ Записать тренировку' }))
    expect(onNewWorkout).toHaveBeenCalledOnce()
  })

  it('все отдохнуло, одна группа «давно» — полоска свернута, подсказка остается (fb_9376ae43)', () => {
    const g = (group, extra = {}) => ({ group, state: 'ready', bucket: 'fresh', daysSince: 3, ...extra })
    vi.mocked(useLiveQuery).mockReturnValue({
      ...readyHome,
      freshness: { recovery: [g('грудь'), g('спина'), g('трапеции', { bucket: 'overdue', daysSince: 14 })] },
    })
    const { container, unmount } = render(<HomeScreen user={user} />)
    expect(screen.getByText('Все группы готовы к нагрузке')).toBeInTheDocument()
    expect(container.querySelector('.fr-strip')).toBeNull()
    expect(screen.getByText(/трапеции/)).toBeInTheDocument()
    unmount()

    // группа еще отдыхает — полоска нужна
    vi.mocked(useLiveQuery).mockReturnValue({
      ...readyHome,
      freshness: { recovery: [g('грудь', { state: 'resting', daysSince: 1 }), g('спина')] },
    })
    const again = render(<HomeScreen user={user} />)
    expect(again.container.querySelector('.fr-strip')).not.toBeNull()
  })
})

it('сравнивает полные недели и передает упражнение и показатель на график', () => {
  const onBrowseProgress = vi.fn()
  const weekly = { from: '2026-11-30', to: '2026-12-27', rows: [
    { id: 'a', name: 'Жим штанги', loads: [null, 200, 300, 450], best: [null, 50, 60, 60] },
    { id: 'b', name: 'Жим ногами', loads: [null, null, 500, null], best: [null, null, 100, null] },
    { id: 'c', name: 'Тяга', loads: [null, 420, null, null], best: [null, 70, null, null] },
  ] }
  vi.mocked(useLiveQuery).mockReturnValue({ ...readyHome, summary: { ...readyHome.summary, weekly } })
  render(<HomeScreen user={user} onBrowseProgress={onBrowseProgress} monthlyAutoBlocked />)
  const controls = screen.getByRole('group', { name: 'Показатель' })
  expect(controls.firstElementChild).toHaveTextContent('Лучший подход')
  expect(controls.lastElementChild).toHaveTextContent('Тоннаж')
  expect(controls.firstElementChild).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText('График за 4 недели · сравнение двух последних')).toBeVisible()
  expect(screen.getAllByText('Нет сравнения')).toHaveLength(2)
  expect(screen.getByText('14 дек · 100 кг')).toBeVisible()
  expect(screen.getByText('7 дек · 70 кг')).toBeVisible()
  fireEvent.click(screen.getByText('60 → 60 кг'))
  expect(onBrowseProgress).toHaveBeenCalledWith({ exerciseId: 'a', tonnage: false, weekly: true })
  fireEvent.click(screen.getByText('Тоннаж'))
  expect(screen.getByText('7 дек · 420 кг')).toBeVisible()
  fireEvent.click(screen.getByText('+50%'))
  expect(onBrowseProgress).toHaveBeenCalledWith({ exerciseId: 'a', tonnage: true, weekly: true })
  fireEvent.click(screen.getByText('Лучший подход'))
  fireEvent.click(screen.getByText('60 → 60 кг'))
  expect(onBrowseProgress).toHaveBeenLastCalledWith({ exerciseId: 'a', tonnage: false, weekly: true })
  fireEvent.click(screen.getByText('Все упражнения'))
  expect(onBrowseProgress).toHaveBeenLastCalledWith({ exerciseId: null, tonnage: false, weekly: true })
})
