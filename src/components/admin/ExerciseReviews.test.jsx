// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ExerciseReviews from './ExerciseReviews.jsx'
import { adminExerciseReviews, adminResolveExerciseReview } from '../../lib/admin.js'

vi.mock('../../lib/admin.js', () => ({ adminExerciseReviews: vi.fn(), adminResolveExerciseReview: vi.fn() }))
const row = { exercise_id: 'ex', revision: 'a', status: 'suggest',
  card: { name: 'Разгибание', muscle_group: 'плечи', submuscle: 'delt_side', secondary: ['biceps'] },
  result: { reason: 'Разгибание в локте', muscle_group: 'трицепс', submuscle: 'triceps', secondary: [] } }
beforeEach(() => { vi.resetAllMocks() })

async function open() {
  const user = userEvent.setup()
  render(<ExerciseReviews />)
  await waitFor(() => expect(screen.getByText('Обновить список')).toBeEnabled())
  return user
}

it('показывает обе разметки и применяет только по нажатию', async () => {
  adminExerciseReviews.mockResolvedValue([row])
  adminResolveExerciseReview.mockResolvedValue(true)
  const user = await open()
  expect(screen.getByText(/Сейчас — плечи.*Вторичные — бицепс/)).toBeVisible()
  expect(screen.getByText(/Предложение — трицепс/)).toBeVisible()
  expect(adminResolveExerciseReview).not.toHaveBeenCalled()
  await user.click(screen.getByText('Применить'))
  expect(adminResolveExerciseReview).toHaveBeenCalledWith(row, true)
  expect(screen.getByText('Разметка обновлена.')).toBeVisible()
})

it('неоднозначную карточку можно оставить, устаревшее решение видно', async () => {
  const unclear = { ...row, status: 'unclear', result: { reason: 'Какой хват?' } }
  adminExerciseReviews.mockResolvedValue([unclear])
  adminResolveExerciseReview.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  const user = await open()
  expect(screen.getByText(/Нужно уточнить/)).toBeVisible()
  expect(screen.queryByText('Применить')).toBeNull()
  await user.click(screen.getByText('Оставить как есть'))
  expect(adminResolveExerciseReview).toHaveBeenCalledWith(unclear, false)
  expect(screen.getByText(/уже изменилась/)).toBeVisible()
  await user.click(screen.getByText('Обновить список'))
  await user.click(screen.getByText('Оставить как есть'))
  expect(screen.getByText('Предложение закрыто.')).toBeVisible()
})

it('показывает предложение для упражнения без текущей разметки', async () => {
  adminExerciseReviews.mockResolvedValue([{ ...row, card: { name: 'Разгибание', secondary: [] } }])
  await open()
  expect(screen.getByText('Сейчас — Не указаны')).toBeVisible()
})

it('повторяет загрузку и сохраняет карточку при ошибке решения', async () => {
  adminExerciseReviews.mockRejectedValueOnce(Error()).mockResolvedValueOnce([row]).mockResolvedValueOnce([])
  adminResolveExerciseReview.mockRejectedValue(Error())
  const user = await open()
  expect(screen.getByText(/Не удалось загрузить/)).toBeVisible()
  await user.click(screen.getByText('Обновить список'))
  await user.click(screen.getByText('Применить'))
  expect(screen.getByText(/Не удалось сохранить/)).toBeVisible()
  await user.click(screen.getByText('Обновить список'))
  expect(screen.getByText('Предложений пока нет.')).toBeVisible()
})
