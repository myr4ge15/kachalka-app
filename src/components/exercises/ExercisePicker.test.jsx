// @vitest-environment jsdom
//
// Пикер — единственная точка, где умный поиск встречается с фильтром по группе
// и с предложением «+ Создать». Чистая шкала ранжирования покрыта в
// lib/exerciseSearch.test.js; здесь — только эта склейка.
import { useState } from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import ExercisePicker from './ExercisePicker.jsx'

const CATALOG = [
  { id: 'bench', name: 'Жим лежа', muscle_group: 'грудь', submuscle: 'chest_middle', secondary: ['triceps'] },
  { id: 'pulldown', name: 'Тяга верхнего блока', muscle_group: 'спина', submuscle: 'lats', secondary: [] },
  { id: 'press-seated', name: 'Жим гантелей сидя', muscle_group: 'плечи', submuscle: 'delt_front', secondary: [] },
]

function renderPicker(over = {}) {
  const onPick = vi.fn()
  const onCreate = vi.fn()
  render(
    <ExercisePicker
      exercises={CATALOG}
      onPick={onPick}
      onClose={vi.fn()}
      onCreate={onCreate}
      {...over}
    />
  )
  return { onPick, onCreate, search: screen.getByPlaceholderText('Поиск по названию…') }
}

const type = (input, value) => fireEvent.change(input, { target: { value } })

it('добавляет отмеченные в порядке выбора после смены поиска и группы', () => {
  const onPickMany = vi.fn()
  const { search } = renderPicker({ selectMany: true, onPickMany })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Тяга верхнего блока' }))
  fireEvent.click(screen.getByRole('button', { name: 'грудь' }))
  type(search, 'жим')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Жим лежа' }))
  fireEvent.click(screen.getByRole('button', { name: 'Добавить · 2' }))
  expect(onPickMany).toHaveBeenCalledWith([CATALOG[1], CATALOG[0]])
})

describe('ExercisePicker — мышцы в строке упражнения', () => {
  it('показывает группу, основную и дополнительные мышцы до выбора', () => {
    const { onPick } = renderPicker({ favorites: ['bench'], onToggleFavorite: vi.fn() })
    const row = screen.getByRole('button', { name: 'Жим лежа', exact: true })
    expect(row).toHaveAccessibleDescription('Грудь · середина груди Также — трицепс')
    expect(onPick).not.toHaveBeenCalled()
    fireEvent.click(row)
    expect(onPick).toHaveBeenCalledWith(CATALOG[0])
  })

  it('оставляет группу у старых и кардио-упражнений, пропускает неизвестные и дубли', () => {
    renderPicker({ exercises: [
      { id: 'old', name: 'Старое упражнение', muscle_group: 'ноги', submuscle: 'unrecognized' },
      { id: 'run', name: 'Бег', muscle_group: 'кардио', submuscle: 'cardio', secondary: ['quads'] },
      { id: 'triceps', name: 'Разгибание рук', submuscle: 'triceps',
        secondary: ['triceps', 'cardio', 'missing', 'forearms', 'forearms'] },
      { id: 'empty', name: 'Упражнение без группы' },
    ] })
    expect(screen.getByRole('button', { name: 'Старое упражнение' })).toHaveAccessibleDescription('Ноги')
    expect(screen.getByRole('button', { name: 'Бег' })).toHaveAccessibleDescription('Кардио')
    expect(screen.getByRole('button', { name: 'Разгибание рук' })).toHaveAccessibleDescription('Трицепс Также — предплечья')
    expect(screen.getByRole('button', { name: 'Упражнение без группы' })).not.toHaveAttribute('aria-describedby')
  })
})

describe('ExercisePicker — умный поиск', () => {
  it('при открытии поиск не в фокусе — клавиатура не закрывает справочник (v6.12.0)', () => {
    const { search } = renderPicker()
    expect(search).not.toHaveFocus()
  })

  it('Enter завершает поиск, сохраняя запрос, а во время ввода через IME оставляет фокус', () => {
    const { search, onPick } = renderPicker()
    search.focus()
    type(search, 'жим')
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    expect(search).toHaveFocus()
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(search).not.toHaveFocus()
    expect(search).toHaveValue('жим')
    expect(onPick).not.toHaveBeenCalled()
  })

  it('находит упражнение по мышце и объясняет это заголовком', async () => {
    const { search } = renderPicker()
    type(search, 'плеч')

    expect(await screen.findByText('По мышцам')).toBeInTheDocument()
    expect(screen.getByText('Жим гантелей сидя')).toBeInTheDocument()
    expect(screen.queryByText('Жим лежа')).not.toBeInTheDocument()
    // Просмотр группы — не заявка на упражнение с названием «плеч».
    expect(screen.queryByText(/Создать/)).not.toBeInTheDocument()
    expect(screen.getByText('Добавить свое упражнение')).toBeInTheDocument()
  })

  it('находит существующее упражнение без е и не предлагает создать дубль', async () => {
    const { search } = renderPicker()
    type(search, 'жим лежа')

    expect(await screen.findByText('Жим лежа')).toBeInTheDocument()
    expect(screen.queryByText(/Создать/)).not.toBeInTheDocument()
  })

  it('предлагает создать только реально новое название', async () => {
    const { search } = renderPicker()
    type(search, 'Жим Арнольда')

    expect(await screen.findByText('+ Создать «Жим Арнольда»')).toBeInTheDocument()
  })

  it('фильтр по группе сужает результат поиска', async () => {
    const { search } = renderPicker()
    type(search, 'жим')
    expect(await screen.findByText('Жим гантелей сидя')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'грудь' }))

    expect(await screen.findByText('Жим лежа')).toBeInTheDocument()
    expect(screen.queryByText('Жим гантелей сидя')).not.toBeInTheDocument()
  })

  it('выбор из блока «По мышцам» отдает упражнение родителю', async () => {
    const { search, onPick } = renderPicker()
    type(search, 'плеч')

    fireEvent.click(await screen.findByText('Жим гантелей сидя'))
    expect(onPick).toHaveBeenCalledWith(CATALOG[2])
  })
})

describe('ExercisePicker — ⭐ избранные (v6.5.0)', () => {
  it('без onToggleFavorite звезд нет', () => {
    renderPicker()
    expect(screen.queryByRole('button', { name: 'В избранное' })).not.toBeInTheDocument()
  })

  it('избранное — первым блоком и не дублируется в «Недавних»', () => {
    renderPicker({
      favorites: ['pulldown'],
      onToggleFavorite: vi.fn(),
      usage: { recent: ['pulldown', 'bench'], frequent: [] },
    })
    const titles = screen.getAllByText(/^(Избранные|Недавние|Все упражнения)$/).map((n) => n.textContent)
    expect(titles).toEqual(['Избранные', 'Недавние', 'Все упражнения'])
    // Тяга — только в избранном, жим — только в недавних, в «Все» — остаток.
    expect(screen.getAllByText('Тяга верхнего блока')).toHaveLength(1)
    expect(screen.getAllByText('Жим лежа')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Убрать из избранного' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('тап по звезде переключает избранное и НЕ добавляет упражнение', () => {
    const onToggleFavorite = vi.fn()
    const { onPick } = renderPicker({ onToggleFavorite })
    fireEvent.click(screen.getAllByRole('button', { name: 'В избранное' })[0])
    expect(onToggleFavorite).toHaveBeenCalledWith('bench')
    expect(onPick).not.toHaveBeenCalled()
  })

  it('при поиске блок избранного прячется, звезды в результатах остаются', async () => {
    const { search } = renderPicker({ favorites: ['bench'], onToggleFavorite: vi.fn() })
    type(search, 'жим')
    expect(await screen.findByText('Жим гантелей сидя')).toBeInTheDocument()
    expect(screen.queryByText('Избранные')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Убрать из избранного' })).toBeInTheDocument()
  })

  // РЕВЬЮ-КОДА-2026-10-02: снятие звезды в «Избранных» уводило строку из-под пальца.
  it('снятая в «Избранных» звезда оставляет строку на месте до смены запроса', async () => {
    function Host() {
      const [favs, setFavs] = useState(['pulldown', 'bench'])
      const toggle = (id) => setFavs((f) => (f.includes(id) ? f.filter((x) => x !== id) : [id, ...f]))
      return (
        <ExercisePicker exercises={CATALOG} favorites={favs} onToggleFavorite={toggle}
          onPick={vi.fn()} onClose={vi.fn()} usage={{ recent: ['bench'], frequent: [] }} />
      )
    }
    render(<Host />)
    const favBlock = () => {
      const rows = []
      let el = screen.getByText('Избранные').nextElementSibling
      while (el && !el.classList.contains('group-title')) { rows.push(el); el = el.nextElementSibling }
      return rows.map((r) => r.querySelector('.picker-exercise-name').textContent)
    }
    expect(favBlock()).toEqual(['Тяга верхнего блока', 'Жим лежа'])

    // Снимаем звезду с первой строки — она на месте, звезда пустая, жим не съехал.
    fireEvent.click(screen.getAllByRole('button', { name: 'Убрать из избранного' })[0])
    expect(favBlock()).toEqual(['Тяга верхнего блока', 'Жим лежа'])
    const firstStar = () => screen.getByText('Избранные').nextElementSibling.querySelector('.picker-star')
    expect(firstStar()).toHaveAttribute('aria-pressed', 'false')
    // И не задваивается в «Недавних»/«Все».
    expect(screen.getAllByText('Тяга верхнего блока')).toHaveLength(1)

    // Вернули звезду — строка все там же, а не наверху «свежих».
    fireEvent.click(firstStar())
    expect(firstStar()).toHaveAttribute('aria-pressed', 'true')
    expect(favBlock()).toEqual(['Тяга верхнего блока', 'Жим лежа'])

    // Сняли снова и сменили запрос — блок пересобирается по факту.
    fireEvent.click(screen.getAllByRole('button', { name: 'Убрать из избранного' })[0])
    const search = screen.getByPlaceholderText('Поиск по названию…')
    type(search, 'x')
    type(search, '')
    expect(await screen.findByText('Избранные')).toBeInTheDocument()
    expect(favBlock()).toEqual(['Жим лежа'])
  })
})

describe('ExercisePicker — позиция списка (v7.1.7)', () => {
  it('смена группы и поиска возвращает список к началу, первый показ не трогает', () => {
    renderPicker()
    const list = document.querySelector('.picker-list')
    list.scrollTop = 0
    expect(list.scrollTop).toBe(0)
    list.scrollTop = 400 // пролистали «все» вниз
    fireEvent.click(screen.getByRole('button', { name: 'спина' }))
    expect(list.scrollTop).toBe(0)
    list.scrollTop = 300
    type(screen.getByPlaceholderText('Поиск по названию…'), 'тяга')
    expect(list.scrollTop).toBe(0)
  })

  it('перерисовка без смены фильтра позицию не сбрасывает', () => {
    const { rerender } = render(
      <ExercisePicker exercises={CATALOG} onPick={vi.fn()} onClose={vi.fn()} />
    )
    const list = document.querySelector('.picker-list')
    list.scrollTop = 250
    rerender(<ExercisePicker exercises={[...CATALOG]} onPick={vi.fn()} onClose={vi.fn()} />)
    expect(list.scrollTop).toBe(250)
  })
})

describe('ExercisePicker — подсказка «Как выполнять» (v8.0.0)', () => {
  const slugOf = (e) => (e.id === 'pulldown' ? 'lat-pulldown' : null)

  it('запоминает вид отдельно для каждой учетки и возвращает подсказку при ошибке картинки', async () => {
    const open = userId => render(<ExercisePicker exercises={CATALOG} userId={userId}
      techniqueSlugOf={slugOf} onPick={vi.fn()} onClose={vi.fn()} />)
    const mode = name => screen.getByRole('button', { name })
    const first = open('alice')
    expect(mode('Список')).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(mode('С картинками'))
    const image = await screen.findByAltText('')
    expect(image).toHaveAttribute('src', expect.stringContaining('lat-pulldown-1.png?v=2'))
    fireEvent.error(image)
    expect(mode('Как выполнять: Тяга верхнего блока').querySelector('svg')).toBeTruthy()
    first.unmount()
    const other = open('bob')
    expect(mode('Список')).toHaveAttribute('aria-pressed', 'true')
    other.unmount()
    const again = open('alice')
    expect(await screen.findByAltText('')).toBeInTheDocument()
    fireEvent.click(mode('Список'))
    expect(screen.queryByAltText('')).toBeNull()
    again.unmount()
    open('alice')
    expect(mode('Список')).toHaveAttribute('aria-pressed', 'true')
  })

  it('при импорте сохраняет поиск и показывает кадр только в режиме с картинками', async () => {
    const { search, onPick } = renderPicker({ userId: 'import-user' })
    type(search, 'гантелей')
    expect(screen.queryByRole('button', { name: /Как выполнять/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'С картинками' }))
    expect(await screen.findByAltText('')).toHaveAttribute('src', expect.stringContaining('seated-dumbbell-press-1.png'))
    expect(search).toHaveValue('гантелей')
    fireEvent.click(screen.getByRole('button', { name: 'Жим гантелей сидя' }))
    expect(onPick).toHaveBeenCalledWith(CATALOG[2])
  })

  it('без techniqueSlugOf кнопок «i» нет', () => {
    renderPicker()
    expect(screen.queryByRole('button', { name: /Как выполнять/ })).toBeNull()
  })

  it('кнопка «i» только у упражнений с подсказкой', () => {
    renderPicker({ techniqueSlugOf: slugOf })
    expect(screen.getAllByRole('button', { name: /Как выполнять/ })).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Как выполнять: Тяга верхнего блока' })).toBeInTheDocument()
  })

  it('строки без подсказки держат пустое место под «i» — названия ровной колонкой', () => {
    const { container } = render(
      <ExercisePicker exercises={CATALOG} techniqueSlugOf={slugOf} onPick={vi.fn()} onClose={vi.fn()} />
    )
    expect(document.querySelectorAll('.picker-row')).toHaveLength(CATALOG.length)
    expect(document.querySelectorAll('.picker-row > .technique-slot')).toHaveLength(CATALOG.length - 1)
    expect(container).toBeTruthy()
  })

  it('нажатие открывает подсказку, не выбирает упражнение; закрытие возвращает к тому же поиску', async () => {
    const { onPick, search } = renderPicker({ techniqueSlugOf: slugOf, onToggleFavorite: vi.fn() })
    type(search, 'тяга')
    fireEvent.click(await screen.findByRole('button', { name: 'Как выполнять: Тяга верхнего блока' }))
    expect(await screen.findByRole('dialog', { name: 'Тяга верхнего блока' })).toBeInTheDocument()
    expect(await screen.findByText('Частые ошибки')).toBeInTheDocument()
    expect(onPick).not.toHaveBeenCalled()

    fireEvent.click(screen.getAllByRole('button', { name: 'закрыть' }).at(-1))
    expect(screen.queryByText('Частые ошибки')).toBeNull()
    expect(screen.getByPlaceholderText('Поиск по названию…')).toHaveValue('тяга')
    expect(onPick).not.toHaveBeenCalled()
  })
})

describe('ExercisePicker — крестик в поиске (v8.0.0)', () => {
  it('появляется с текстом, очищает поиск и оставляет фокус в поле', () => {
    const { search } = renderPicker()
    expect(screen.queryByRole('button', { name: 'Очистить поиск' })).toBeNull()
    type(search, 'тяга')
    fireEvent.click(screen.getByRole('button', { name: 'Очистить поиск' }))
    expect(search).toHaveValue('')
    expect(search).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Очистить поиск' })).toBeNull()
  })
})
