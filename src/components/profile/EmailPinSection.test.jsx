// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { enrollEmailPin, getEmailPinLogin } from '../../lib/auth.js'
import EmailPinSection from './EmailPinSection.jsx'

vi.mock('../../lib/auth.js', () => ({ enrollEmailPin: vi.fn(), getEmailPinLogin: vi.fn() }))

it('участник добавляет PIN к своему ID и видит сохраненный логин', async () => {
  getEmailPinLogin.mockResolvedValue(null)
  enrollEmailPin.mockResolvedValue({})
  render(<EmailPinSection userId="original-profile" />)
  fireEvent.click(screen.getByRole('button', { name: /Вход по логину и PIN/ }))
  const login = await screen.findByLabelText('Логин (для входа)')
  const save = screen.getByRole('button', { name: 'Сохранить логин и PIN' })
  fireEvent.click(save)
  expect(await screen.findByRole('alert')).toHaveTextContent('Придумай логин')
  fireEvent.change(login, { target: { value: 'Member' } })
  fireEvent.change(screen.getByLabelText('Новый PIN — 4 цифры'), { target: { value: '3842' } })
  fireEvent.change(screen.getByLabelText('Новый PIN еще раз'), { target: { value: '3842' } })
  fireEvent.click(save)
  expect(await screen.findByText('Настроен · member')).toBeVisible()
  expect(enrollEmailPin).toHaveBeenCalledWith('original-profile', { login: 'member', pin: '3842' })
})

it('показывает настроенный логин после повторной проверки и закрывает незаполненную форму', async () => {
  getEmailPinLogin.mockRejectedValueOnce(new Error()).mockResolvedValueOnce(null).mockResolvedValueOnce('old_member')
  render(<EmailPinSection userId="original-profile" />)
  const open = () => fireEvent.click(screen.getByRole('button', { name: /Вход по логину и PIN/ }))
  open()
  expect(await screen.findByRole('alert')).toHaveTextContent('интернету')
  open()
  fireEvent.click(await screen.findByRole('button', { name: 'Закрыть' }))
  open()
  expect(await screen.findByText('Настроен · old_member')).toBeVisible()
})

it('занятый логин можно исправить, сохранив введенный PIN', async () => {
  getEmailPinLogin.mockResolvedValueOnce(null)
  enrollEmailPin.mockRejectedValueOnce(new Error('Логин занят')).mockResolvedValueOnce({})
  render(<EmailPinSection userId="original-profile" />)
  fireEvent.click(screen.getByRole('button', { name: /Вход по логину и PIN/ }))
  const login = await screen.findByLabelText('Логин (для входа)')
  const save = screen.getByRole('button', { name: 'Сохранить логин и PIN' })
  fireEvent.change(login, { target: { value: 'member' } })
  fireEvent.change(screen.getByLabelText('Новый PIN — 4 цифры'), { target: { value: '3842' } })
  fireEvent.change(screen.getByLabelText('Новый PIN еще раз'), { target: { value: '3842' } })
  fireEvent.click(save)
  expect(await screen.findByRole('alert')).toHaveTextContent('Логин занят')
  fireEvent.change(login, { target: { value: 'member2' } })
  fireEvent.click(save)
  expect(await screen.findByText('Настроен · member2')).toBeVisible()
})

it.each([true, false])('при смене профиля поздний ответ проверки не меняет экран, успех %s', async success => {
  const request = Promise.withResolvers()
  getEmailPinLogin.mockReturnValueOnce(request.promise)
  const view = render(<EmailPinSection key="first" userId="first" />)
  fireEvent.click(screen.getByRole('button', { name: /Вход по логину и PIN/ }))
  expect(screen.getByText('Проверяю…')).toBeVisible()
  view.rerender(<EmailPinSection key="second" userId="second" />)
  await act(async () => { if (success) request.resolve('first_member'); else request.reject(new Error()) })
  expect(screen.getByText('Настроить или посмотреть свой логин')).toBeVisible()
  expect(screen.queryByRole('alert')).toBeNull()
})
