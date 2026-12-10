// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import FeedScreen from './FeedScreen.jsx'
import { fetchFeed } from '../db/feed.js'
import { toggleReaction } from '../db/repo.js'
import { syncNow } from '../db/sync.js'
import { vibrate } from '../lib/haptics.js'
import { emitReselect } from '../lib/appEvents.js'

// Склейка экрана: кэш → карточки, обновление (вход/повтор вкладки/жест/кнопка),
// реакции, приватный режим. Данные витрины — db/feed.js (свои тесты).
const mocks = vi.hoisted(() => ({ feed: undefined, users: [], priv: false, railHidden: false }))
vi.mock('dexie-react-hooks', () => ({
  useLiveQuery: (fn, _deps, def) => { const v = fn(); return v === undefined ? def : v },
}))
vi.mock('../db/feed.js', () => ({ getCachedFeed: () => mocks.feed, fetchFeed: vi.fn() }))
vi.mock('../db/disciplines.js', () => ({ ratingRailHidden: () => mocks.railHidden }))
vi.mock('../db/repo.js', () => ({
  getUsers: () => mocks.users,
  getPrivacyFlag: () => mocks.priv,
  toggleReaction: vi.fn(),
}))
vi.mock('../db/sync.js', () => ({ syncNow: vi.fn() }))
vi.mock('../lib/haptics.js', () => ({ vibrate: vi.fn(), HAPTIC: { tap: 10 } }))
vi.mock('./Leaderboard.jsx', () => ({ default: () => <div data-testid="leaderboard" /> }))

const ME = { id: 'me', name: 'Саня' }
const post = (over) => ({
  id: 'w1', user_id: 'petya', user_name: 'Петя', performed_at: '2026-10-04T18:00:00Z',
  entries: [{ exercise_id: 'bench', name: 'Жим лежа', metric: 'weight', sets: [{ weight: 80, reps: 5 }, { weight: 80, reps: 5 }] }],
  exCount: 1, setCount: 2, tonnage: 800, reactions: [], prs: [], ...over,
})

let online
function renderFeed(props = {}) {
  const onOpenMember = vi.fn()
  const utils = render(<div className="content"><FeedScreen user={ME} onOpenMember={onOpenMember} {...props} /></div>)
  return { ...utils, onOpenMember }
}

describe('FeedScreen', () => {
  beforeEach(() => {
    mocks.feed = undefined
    mocks.users = [{ id: 'me', name: 'Саня' }, { id: 'petya', avatar_url: null }]
    mocks.priv = false
    online = true
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
    vi.mocked(fetchFeed).mockReset().mockResolvedValue()
    vi.mocked(toggleReaction).mockReset().mockResolvedValue()
    vi.mocked(syncNow).mockReset()
    vi.mocked(vibrate).mockReset()
  })
  afterEach(() => { vi.restoreAllMocks() })

  it.each([['block', 7, 'Номер блока 7 × 12', '+2 повт.'], ['lb', 100, '100 lb × 12', '+2 lb']])(
    'показывает прирост рядом с текущим подходом (%s)', (unit, value, label, delta) => {
      const set = { weight: 0, reps: 12, load_input: { unit, value } }
      mocks.feed = [post({ entries: [{ exercise_id: 'lat', name: 'Тяга', metric: 'weight', sets: [set], loadGain: { index: 0, delta: 2 } }] })]
      renderFeed()
      expect(screen.getByText(delta).parentElement).toHaveTextContent(label)
      expect(screen.queryByText(/В прошлый раз/)).not.toBeInTheDocument()
    })

  it('кэша еще нет — каркас; при входе тянет свежую ленту и пишет «обновлено»', async () => {
    renderFeed()
    expect(screen.getByLabelText('Загрузка')).toBeInTheDocument()
    expect(fetchFeed).toHaveBeenCalledWith('me', undefined, { refreshRecords: true })
    expect(await screen.findByText(/^обновлено /)).toBeInTheDocument()
    expect(screen.getByTestId('leaderboard')).toBeInTheDocument()
  })

  it('карточка: автор, подходы, итоги, подсветка из пуша; тап по шапке — профиль с якорем', async () => {
    mocks.feed = [post({ prs: [] }), post({ id: 'w2', user_id: 'me', user_name: 'Саня' })]
    const { container, onOpenMember } = renderFeed({ flashId: 'w2' })
    await waitFor(() => expect(fetchFeed).toHaveBeenCalled())
    expect(screen.getAllByText('80×5, 80×5')).toHaveLength(2)
    expect(screen.getAllByText('1 упр. · 2 подх. · 800 кг тоннаж')).toHaveLength(2)
    expect(container.querySelectorAll('.feed-card--flash')).toHaveLength(1)
    expect(screen.getByText('я')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Открыть профиль: Петя' }))
    expect(onOpenMember).toHaveBeenCalledWith('petya', 'feed-w1')
    expect(screen.getByRole('button', { name: 'Открыть мой профиль' })).toBeInTheDocument()
  })

  it('реакция на чужую тренировку: вибро, очередь с моим именем, синк при сети', async () => {
    mocks.feed = [post()]
    renderFeed()
    fireEvent.click(screen.getByRole('button', { name: /🔥/ }))
    expect(vibrate).toHaveBeenCalled()
    expect(toggleReaction).toHaveBeenCalledWith({ userId: 'me', userName: 'Саня', workoutId: 'w1', kind: 'fire', mine: false })
    await waitFor(() => expect(syncNow).toHaveBeenCalledWith('me'))
  })

  it('закрытие листа передает в навигацию именно открывший его запрос', async () => {
    mocks.feed = [post({ comments: [
      { id: 'c1', workout_id: 'w1', user_id: 'petya', name: 'Петя', body: 'Первый комментарий' },
    ] })]
    const thread = { workoutId: 'w1', commentId: 'c1', seq: 1 }
    const onDismissThread = vi.fn()
    renderFeed({ thread, onDismissThread })
    expect(await screen.findByText('Первый комментарий')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'закрыть' }))
    expect(onDismissThread).toHaveBeenCalledExactlyOnceWith(thread)
    expect(screen.queryByRole('dialog', { name: 'Комментарии' })).not.toBeInTheDocument()
  })

  it('снятие своей реакции — без вибро; офлайн — без синка', async () => {
    online = false
    mocks.feed = [post({ reactions: [{ user_id: 'me', name: 'Саня', kind: 'clap' }] })]
    renderFeed()
    fireEvent.click(screen.getByRole('button', { name: /👏/ }))
    await waitFor(() => expect(toggleReaction).toHaveBeenCalledWith(expect.objectContaining({ kind: 'clap', mine: true })))
    expect(vibrate).not.toHaveBeenCalled()
    expect(syncNow).not.toHaveBeenCalled()
  })

  it('офлайн без кэша — объяснение, к серверу не ходим; с кэшем — молча показываем кэш', () => {
    online = false
    mocks.feed = []
    const { unmount } = renderFeed()
    expect(screen.getByText(/Лента недоступна офлайн/)).toBeInTheDocument()
    expect(fetchFeed).not.toHaveBeenCalled()
    unmount()
    mocks.feed = [post()]
    renderFeed()
    expect(screen.getByText('Показаны сохранённые тренировки')).toBeVisible()
  })

  it('офлайн при запуске: кэш подгрузился позже — плашки «недоступна» нет', () => {
    online = false
    mocks.feed = undefined // кэш еще читается
    const { rerender } = renderFeed()
    mocks.feed = [post()]
    rerender(<div className="content"><FeedScreen user={ME} onOpenMember={vi.fn()} /></div>)
    expect(screen.getByText('Петя')).toBeInTheDocument()
    expect(screen.getByText('Показаны сохранённые тренировки')).toBeVisible()
  })

  it('ошибка обновления — баннер; кнопка «Обновить» повторяет', async () => {
    vi.mocked(fetchFeed).mockRejectedValueOnce(new Error('503'))
    mocks.feed = []
    renderFeed()
    expect(await screen.findByText('Не удалось загрузить ленту')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    await waitFor(() => expect(screen.queryByText(/Не удалось загрузить/)).toBeNull())
    expect(fetchFeed).toHaveBeenCalledTimes(2)
  })

  it('пустая лента (v9.0.0): у всех подсказка и кнопки «Друзья» и «Мой круг»', async () => {
    mocks.feed = []
    mocks.priv = true
    const onOpenCircle = vi.fn()
    const onOpenFriends = vi.fn()
    renderFeed({ onOpenCircle, onOpenFriends })
    expect(await screen.findByText('Лента друзей')).toBeInTheDocument()
    expect(screen.getByText('Тренировки друзей и участников твоих кругов')).toBeInTheDocument()
    expect(screen.queryByText(/Приватный режим/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Друзья' }))
    expect(onOpenFriends).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Мой круг' }))
    expect(onOpenCircle).toHaveBeenCalled()
    // Рейтинг есть и у приватного: доски кругов или подсказка (DisciplineLeaderboard).
    expect(screen.getByTestId('leaderboard')).toBeInTheDocument()
  })

  it('рейтинг свернут по умолчанию; раскрытие запоминается для учетки', () => {
    localStorage.clear()
    mocks.feed = []
    const { container, unmount } = renderFeed()
    const toggle = screen.getByRole('button', { name: 'Рейтинг' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(container.querySelector('.feed-rail')).toHaveAttribute('data-open', '0')
    expect(screen.getByTestId('leaderboard')).toBeInTheDocument() // смонтирован, просто скрыт CSS
    fireEvent.click(toggle)
    expect(container.querySelector('.feed-rail')).toHaveAttribute('data-open', '1')
    unmount()
    renderFeed()
    expect(screen.getByRole('button', { name: 'Рейтинг' })).toHaveAttribute('aria-expanded', 'true')
    localStorage.clear()
  })

  it('повторный тап по вкладке «Лента» обновляет; по другой вкладке — нет', async () => {
    mocks.feed = []
    renderFeed()
    await waitFor(() => expect(fetchFeed).toHaveBeenCalledTimes(1))
    await act(async () => { emitReselect('home') })
    expect(fetchFeed).toHaveBeenCalledTimes(1)
    await act(async () => { emitReselect('feed') })
    expect(fetchFeed).toHaveBeenCalledTimes(2)
  })

  it.each([-100, 100])('горизонтальный жест %s не перехватывается обновлением Ленты', async (dx) => {
    mocks.feed = [post()]
    const { container } = renderFeed()
    await waitFor(() => expect(screen.getByText(/^обновлено /)).toBeInTheDocument())
    const sc = container.querySelector('.content')
    fireEvent.touchStart(sc, { touches: [{ clientX: 200, clientY: 100 }] })
    expect(fireEvent.touchMove(sc, { touches: [{ clientX: 200 + dx, clientY: 105 }] })).toBe(true)
    expect(fireEvent.touchMove(sc, { touches: [{ clientX: 200 + dx, clientY: 500 }] })).toBe(true)
    fireEvent.touchEnd(sc)
    expect(fetchFeed).toHaveBeenCalledTimes(1)
  })

  it('pull-to-refresh у верха: дотянул до порога — обновление с вибро; не дотянул — нет', async () => {
    mocks.feed = [post()]
    const { container } = renderFeed()
    await waitFor(() => expect(screen.getByText(/^обновлено /)).toBeInTheDocument())
    const sc = container.querySelector('.content')
    const pull = (dy) => {
      fireEvent.touchStart(sc, { touches: [{ clientY: 100 }] })
      fireEvent.touchMove(sc, { touches: [{ clientY: 100 + dy }] })
      fireEvent.touchEnd(sc)
    }
    pull(40)
    expect(fetchFeed).toHaveBeenCalledTimes(1)
    await act(async () => { pull(400) })
    expect(fetchFeed).toHaveBeenCalledTimes(2)
    expect(vibrate).toHaveBeenCalled()
  })

  it('pull-to-refresh молчит, пока Лента скрыта под вложенным экраном (inert, UI-ревью 23.10)', async () => {
    mocks.feed = [post()]
    const { container } = render(
      <div className="content"><div inert><FeedScreen user={ME} onOpenMember={vi.fn()} /></div></div>)
    await waitFor(() => expect(fetchFeed).toHaveBeenCalledTimes(1))
    const sc = container.querySelector('.content')
    fireEvent.touchStart(sc, { touches: [{ clientY: 100 }] })
    fireEvent.touchMove(sc, { touches: [{ clientY: 500 }] })
    await act(async () => { fireEvent.touchEnd(sc) })
    expect(fetchFeed).toHaveBeenCalledTimes(1)
    expect(vibrate).not.toHaveBeenCalled()
  })
})

describe('FeedScreen: строка «Рейтинг»', () => {
  afterEach(() => { mocks.railHidden = false })

  it('обычно на месте', () => {
    mocks.feed = []
    render(<FeedScreen user={ME} />)
    expect(screen.getByRole('button', { name: 'Рейтинг' })).toBeInTheDocument()
  })

  it('участник круга без дисциплин: строки нет, но рейтинг смонтирован и обновляет каталог', () => {
    mocks.feed = []
    mocks.railHidden = true
    const { container } = render(<FeedScreen user={ME} />)
    expect(screen.queryByRole('button', { name: 'Рейтинг' })).toBeNull()
    expect(container.querySelector('.feed-rail')).toHaveAttribute('hidden')
    expect(container.querySelector('.feed-layout--solo')).not.toBeNull()
    expect(screen.getByTestId('leaderboard')).toBeInTheDocument()
  })
})

