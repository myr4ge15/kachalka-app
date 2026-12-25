// @vitest-environment jsdom
// Комментарии одной строкой (20.10.2026, fb_152f36fc): в карточке — одна строка с
// аватарками последних комментаторов и счетчиком; ветка — листом во весь экран.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import WorkoutSocial, { lastCommenters } from './WorkoutSocial.jsx'
import { loadCommentMentionFriends, markThreadSeen, refreshCommentThread } from '../../db/comments.js'

vi.mock('../../db/comments.js', () => ({
  postComment: vi.fn(), removeComment: vi.fn(), setCommentLike: vi.fn(), updateComment: vi.fn(),
  refreshCommentThread: vi.fn(),
  markThreadSeen: vi.fn(async () => {}),
  loadCommentMentionFriends: vi.fn(),
}))

const me = { id: 'me', name: 'Сега' }
const c = (id, user_id, name, body = 'текст') => ({
  id, workout_id: 'w1', user_id, name, known: true, avatar_url: null, body, created_at: '2026-10-19T10:00:00Z', like_count: 0, liked: false,
})
const COMMENTS = [c('c1', 'u1', 'Маша', 'первый'), c('c2', 'u2', 'Дима'), c('c3', 'u1', 'Маша'), c('c4', 'u3', 'Петя', 'последний')]
const workout = (comments) => ({ id: 'w1', user_id: 'owner', reactions: [], comments })

beforeEach(() => {
  vi.mocked(loadCommentMentionFriends).mockResolvedValue([])
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => vi.clearAllMocks())

const renderSocial = (props = {}) =>
  render(<WorkoutSocial workout={workout(COMMENTS)} me={me} isMe={false} onReact={vi.fn()} {...props} />)

describe('WorkoutSocial — строка комментариев', () => {
  it('отмечает открытую ветку и новые данные в ней, но не свернутую карточку', () => {
    const { rerender } = renderSocial()
    expect(markThreadSeen).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '4 комментария' }))
    expect(markThreadSeen).toHaveBeenCalledWith('me', 'w1', COMMENTS)
    const next = [...COMMENTS, c('c5', 'u2', 'Дима')]
    rerender(<WorkoutSocial me={me} workout={workout(next)} />)
    expect(markThreadSeen).toHaveBeenLastCalledWith('me', 'w1', next)
    fireEvent.click(screen.getByRole('button', { name: 'закрыть' }))
    rerender(<WorkoutSocial me={me} workout={workout(COMMENTS)} />)
    expect(markThreadSeen).toHaveBeenCalledTimes(2)
  })
  it('переход по пушу читает ветку, а режим наблюдателя нет', () => {
    const { unmount } = renderSocial({ openThread: true, readOnly: true })
    expect(markThreadSeen).not.toHaveBeenCalled()
    unmount()
    renderSocial({ openThread: true, focusCommentId: 'c3' })
    expect(markThreadSeen).toHaveBeenCalledWith('me', 'w1', COMMENTS)
  })
  it('ветка показывает автора, объем и упражнения с отметкой рекорда', () => {
    renderSocial({ openThread: true, workout: {
      ...workout(COMMENTS), user_name: 'Олег', tonnage: 500, exCount: 2, setCount: 4,
      entries: [{ name: 'Жим' }, { name: 'Тяга' }], prs: [{ name: 'Жим' }],
    } })
    const sheet = screen.getByRole('dialog', { name: 'Комментарии' })
    expect(within(sheet).getByText('Олег')).toBeInTheDocument()
    expect(within(sheet).getByText('500')).toBeInTheDocument()
    expect(within(sheet).getByText('Тяга', { exact: false })).toBeInTheDocument()
  })
  it('в карточке — только строка: счетчик и аватарки, текстов комментариев нет', () => {
    const { container } = renderSocial()
    expect(screen.getByRole('button', { name: '4 комментария' })).toBeInTheDocument()
    expect(container.querySelectorAll('.cm-strip-avs .avatar-sm')).toHaveLength(3)
    expect(screen.queryByText('последний')).toBeNull()
    expect(screen.queryByRole('button', { name: /Комментировать/ })).toBeNull() // кнопки в ряду реакций больше нет
  })

  it('последние разные комментаторы, свежий первым, не больше трех', () => {
    expect(lastCommenters(COMMENTS).map((x) => x.name)).toEqual(['Петя', 'Маша', 'Дима'])
    expect(lastCommenters([])).toEqual([])
    expect(lastCommenters(COMMENTS, 2).map((x) => x.name)).toEqual(['Петя', 'Маша'])
  })

  it('тап — лист «Комментарии» со всеми и полем; «закрыть» — назад к карточке', () => {
    renderSocial()
    fireEvent.click(screen.getByRole('button', { name: '4 комментария' }))
    const sheet = screen.getByRole('dialog', { name: 'Комментарии' })
    expect(within(sheet).getByText('первый')).toBeInTheDocument()
    expect(within(sheet).getByText('последний')).toBeInTheDocument()
    expect(within(sheet).getByLabelText('Комментарий')).toBeInTheDocument()
    fireEvent.click(within(sheet).getByRole('button', { name: 'закрыть' }))
    expect(screen.queryByRole('dialog', { name: 'Комментарии' })).toBeNull()
  })

  it('открывает ветку снизу, сохраняя позицию при обновлении комментариев', () => {
    const height = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(900)
    const viewport = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(300)
    try {
      const { rerender } = renderSocial()
      const strip = screen.getByRole('button', { name: '4 комментария' })
      fireEvent.click(strip)
      const scroll = screen.getByRole('dialog', { name: 'Комментарии' }).querySelector('.sheet-scroll')
      expect(scroll.scrollTop).toBe(600)
      scroll.scrollTop = 200
      rerender(<WorkoutSocial workout={workout([...COMMENTS, c('c5', 'u4', 'Ира')])} me={me} />)
      expect(scroll.scrollTop).toBe(200)
    } finally {
      height.mockRestore()
      viewport.mockRestore()
    }
  })

  // fb_ad51c03b, fb_fbbf5381 (26.10.2026): поле внутри прокрутки ездило с перепиской («пружина» у края) и
  // на фокус iOS уводила переписку за экран. Теперь листается только .sheet-scroll, поле — в подвале под ней.
  it('в листе блок ввода — одним узлом в подвале листа, вне прокрутки переписки; без подписи «Видят все…»', () => {
    renderSocial()
    fireEvent.click(screen.getByRole('button', { name: '4 комментария' }))
    const sheet = screen.getByRole('dialog', { name: 'Комментарии' })
    const compose = sheet.querySelector('.cm-compose')
    const scroll = sheet.querySelector('.sheet-scroll')
    expect(compose).toContainElement(within(sheet).getByLabelText('Комментарий'))
    expect(scroll).not.toContainElement(compose)
    expect(compose.parentElement).toHaveClass('cm-foot')
    expect(scroll.nextElementSibling).toBe(compose.parentElement) // подвал — сразу под перепиской
    expect(within(scroll).getByText('последний')).toBeInTheDocument()
    expect(within(sheet).queryByText(/Видят все/)).toBeNull()
  })

  it('без сети плашка «только читать» — тоже в подвале, а не в прокрутке', () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    renderSocial()
    fireEvent.click(screen.getByRole('button', { name: '4 комментария' }))
    const sheet = screen.getByRole('dialog', { name: 'Комментарии' })
    expect(within(sheet).queryByLabelText('Комментарий')).toBeNull()
    expect(sheet.querySelector('.cm-foot')).toHaveTextContent('Нет сети — комментарии только читать')
  })

  // fb_55c046c8 (27.10.2026): клавиатуру при входе в ветку не открываем, и в пустой тоже — курсор по тапу.
  it('комментариев нет — «Оставить комментарий», лист с полем, но без курсора в нем', () => {
    render(<WorkoutSocial workout={workout([])} me={me} isMe={false} onReact={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Оставить комментарий' }))
    expect(screen.getByLabelText('Комментарий')).not.toHaveFocus()
  })

  it('пуш о комментарии — лист открыт сразу', () => {
    renderSocial({ openThread: true })
    expect(screen.getByRole('dialog', { name: 'Комментарии' })).toBeInTheDocument()
  })

  it('предлагает друга, которому видна тренировка, даже если он не писал в ветке', async () => {
    vi.mocked(loadCommentMentionFriends).mockResolvedValue([{ user_id: 'friend', name: 'Кира' }])
    const onOpenMember = vi.fn()
    const comments = [...COMMENTS, c('c5', 'u4', 'Ира', 'Привет, @Кира!')]
    renderSocial({ openThread: true, onOpenMember, workout: workout(comments) })
    const input = screen.getByLabelText('Комментарий')
    fireEvent.change(input, { target: { value: 'Привет, @Ки' } })
    expect(loadCommentMentionFriends).toHaveBeenCalledWith('me', 'w1')
    fireEvent.click(await screen.findByRole('button', { name: 'Кира' }))
    expect(input).toHaveValue('Привет, @Кира ')
    fireEvent.click(screen.getByRole('button', { name: '@Кира' }))
    expect(onOpenMember).toHaveBeenCalledWith('friend', 0)
  })

  it('закрытие ветки из уведомления погашает запрос на открытие', () => {
    const onDismissThread = vi.fn()
    renderSocial({ openThread: true, onDismissThread })
    fireEvent.click(screen.getByRole('button', { name: 'закрыть' }))
    expect(onDismissThread).toHaveBeenCalledOnce()
  })

  it('опрашивает одну ветку до закрытия листа', async () => {
    vi.useFakeTimers()
    try {
      renderSocial()
      expect(refreshCommentThread).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: '4 комментария' }))
      expect(refreshCommentThread).toHaveBeenCalledWith(expect.objectContaining({ workoutId: 'w1', userId: 'me' }))
      await act(() => vi.advanceTimersByTimeAsync(5000))
      expect(refreshCommentThread).toHaveBeenCalledTimes(2)
      const signal = refreshCommentThread.mock.lastCall[0].signal
      fireEvent.click(screen.getByRole('button', { name: 'закрыть' }))
      expect(signal.aborted).toBe(true)
      await act(() => vi.advanceTimersByTimeAsync(5000))
      expect(refreshCommentThread).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('аватар автора открывает его профиль', () => {
    const onOpenMember = vi.fn()
    renderSocial({ openThread: true, onOpenMember })
    fireEvent.click(screen.getAllByRole('button', { name: 'Профиль: Маша' })[0])
    expect(onOpenMember).toHaveBeenCalledWith('u1', 0)
  })

  it('предлагает участника при вводе @ и открывает профиль по упоминанию', () => {
    const onOpenMember = vi.fn()
    const comments = [...COMMENTS, c('c5', 'u4', 'Ира', 'Спасибо, @Маша!')]
    renderSocial({ openThread: true, onOpenMember, workout: workout(comments) })
    const input = screen.getByLabelText('Комментарий')
    fireEvent.change(input, { target: { value: 'Привет, @Ма' } })
    const list = screen.getByRole('list', { name: 'Кого упомянуть' })
    fireEvent.click(within(list).getByRole('button', { name: 'Маша' }))
    expect(input).toHaveValue('Привет, @Маша ')
    fireEvent.click(screen.getByRole('button', { name: '@Маша' }))
    expect(onOpenMember).toHaveBeenCalledWith('u1', 0)
  })

  it('уведомление о комментарии — лист открыт на нем: подсвечен и по центру прокрутки (fb_2277554b)', () => {
    const rects = new Map()
    const orig = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function () {
      return rects.get(this.className.split(' ')[0]) ?? rects.get(this.dataset?.cm) ?? orig.call(this)
    }
    rects.set('sheet-scroll', { top: 100, height: 400 })
    rects.set('c2', { top: 900, height: 60 })
    try {
      renderSocial({ openThread: true, focusCommentId: 'c2' })
      const sheet = screen.getByRole('dialog', { name: 'Комментарии' })
      const item = sheet.querySelector('[data-cm="c2"]')
      expect(item).toHaveClass('cm-item--focus')
      expect(sheet.querySelectorAll('.cm-item--focus')).toHaveLength(1)
      // 900 − 100 = 800 от верха прокрутки, минус (400 − 60) / 2 — пузырь по центру.
      expect(item.closest('.sheet-scroll').scrollTop).toBe(630)
    } finally {
      Element.prototype.getBoundingClientRect = orig
    }
  })

  it('имя комментатора в листе — профиль, лист закрывается', () => {
    const onOpenMember = vi.fn()
    renderSocial({ onOpenMember })
    fireEvent.click(screen.getByRole('button', { name: '4 комментария' }))
    const sheet = screen.getByRole('dialog')
    sheet.querySelector('.sheet-scroll').scrollTop = 240
    fireEvent.click(within(sheet).getAllByRole('button', { name: 'Петя' })[0])
    expect(onOpenMember).toHaveBeenCalledWith('u3', 240)
    expect(screen.queryByRole('dialog', { name: 'Комментарии' })).toBeNull()
  })

  it('после возврата из профиля восстанавливает прокрутку открытой ветки', () => {
    renderSocial({ openThread: true, initialScrollTop: 240 })
    const sheet = screen.getByRole('dialog')
    expect(sheet).toHaveClass('cm-sheet--restored')
    expect(sheet.querySelector('.sheet-scroll').scrollTop).toBe(240)
  })
})

// Режим админа «Видеть всех» (27.10.2026): тренировка человека вне круга — только просмотр.
describe('WorkoutSocial — только просмотр', () => {
  it('открывает профиль автора вне круга только при доступе наблюдателя', () => {
    const comment = { ...COMMENTS[0], known: false }
    const onOpenMember = vi.fn()
    const props = { workout: workout([comment]), me, onOpenMember, openThread: true, readOnly: true }
    const { rerender } = render(<WorkoutSocial {...props} />)
    expect(screen.queryByRole('button', { name: comment.name })).toBeNull()
    rerender(<WorkoutSocial {...props} observerMembers={new Set([comment.user_id])} />)
    fireEvent.click(screen.getByRole('button', { name: comment.name }))
    expect(onOpenMember).toHaveBeenCalledWith(comment.user_id, 0)
    expect(screen.queryByRole('dialog', { name: 'Комментарии' })).toBeNull()
  })

  it('реакции без кнопок, в ветке нет поля, ответа и реакций — подпись «Режим просмотра»', () => {
    const w = { ...workout(COMMENTS), reactions: [{ user_id: 'u1', user_name: 'Маша', kind: 'fire' }] }
    const { container } = render(<WorkoutSocial workout={w} me={me} isMe={false} onReact={vi.fn()} readOnly />)
    expect(container.querySelector('.reaction-btn:not(.static)')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '4 комментария' }))
    const sheet = screen.getByRole('dialog', { name: 'Комментарии' })
    expect(within(sheet).queryByLabelText('Комментарий')).toBeNull()
    expect(within(sheet).getByText('Режим просмотра — писать и отвечать нельзя')).toBeInTheDocument()
    expect(sheet.querySelector('.cm-swipe-ico')).toBeNull()
  })

  it('без комментариев строки «Оставить комментарий» нет', () => {
    render(<WorkoutSocial workout={workout([])} me={me} isMe={false} onReact={vi.fn()} readOnly />)
    expect(screen.queryByRole('button', { name: 'Оставить комментарий' })).toBeNull()
  })
})
