// @vitest-environment jsdom
import { it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import LoadUnitPicker from './LoadUnitPicker.jsx'

it('показывает единицу из карточки и меняет её через список', () => {
  const onChange = vi.fn()
  const view = render(<LoadUnitPicker onChange={onChange} />)
  const select = screen.getByRole('combobox', { name: 'Единица нагрузки' })
  expect(select).toHaveValue('kg')
  expect([...select.options].map(option => option.text)).toEqual(['Килограммы (кг)', 'Фунты (lb)', 'Номер блока'])
  view.rerender(<LoadUnitPicker unit="lb" onChange={onChange} />)
  expect(select).toHaveValue('lb')
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.change(select, { target: { value: 'block' } })
  expect(onChange).toHaveBeenCalledExactlyOnceWith('block')
  fireEvent.pointerDown(select)
  expect(select).toHaveAttribute('data-pointer')
  fireEvent.keyDown(select, { key: 'ArrowDown' })
  expect(select).not.toHaveAttribute('data-pointer')
  fireEvent.pointerDown(select)
  fireEvent.blur(select)
  expect(select).not.toHaveAttribute('data-pointer')
})

it('показывает затронутые подходы и сохраняет старую единицу до подтверждения', () => {
  const onChange = vi.fn()
  render(<LoadUnitPicker unit="kg" sets={[{ weight: 60 }, { weight: '' }]} onChange={onChange} />)
  const select = screen.getByRole('combobox')
  fireEvent.change(select, { target: { value: 'lb' } })
  expect(screen.getByRole('dialog')).toHaveTextContent('подходы 1')
  fireEvent.click(screen.getByRole('button', { name: 'закрыть' }))
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.change(select, { target: { value: 'lb' } })
  fireEvent.click(screen.getByRole('button', { name: /Пересчитать вес · 132.28 lb/ }))
  expect(onChange).toHaveBeenCalledWith('lb', 'convert')
  fireEvent.change(select, { target: { value: 'block' } })
  expect(screen.queryByText(/Пересчитать вес/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /Очистить нагрузку/ }))
  expect(onChange).toHaveBeenCalledWith('block', 'clear')
})
