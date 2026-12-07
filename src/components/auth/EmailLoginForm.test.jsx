// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import EmailLoginForm, { pendingEmailLogin } from './EmailLoginForm.jsx'
import { cancelEmailLogin, finishEmailLogin, resetPinByEmail, sendEmailCode, verifyEmailCode } from '../../lib/auth.js'

vi.mock('../../lib/auth.js', () => ({
  sendEmailCode: vi.fn(),
  resetPinByEmail: vi.fn(),
  verifyEmailCode: vi.fn(),
  finishEmailLogin: vi.fn(),
  cancelEmailLogin: vi.fn(),
  LoginError: Error,
}))

const user = { id: 'profile-id', name: 'Женя', role: 'member', emailLogin: true }
const email = 'member@example.test'
const button = (name) => screen.getByRole('button', { name })
function fill(label, value) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}
async function enterCode() {
  fill('Электронная почта', email)
  fireEvent.click(button('Отправить код'))
  await screen.findByLabelText('Код из письма')
  fill('Код из письма', '01234567')
  fireEvent.click(button('Подтвердить код'))
}

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  vi.resetAllMocks()
  sendEmailCode.mockResolvedValue()
  verifyEmailCode.mockResolvedValue('auth-id')
  cancelEmailLogin.mockResolvedValue()
  finishEmailLogin.mockResolvedValue(user)
})
afterEach(() => vi.restoreAllMocks())

it('при повторном входе передает профиль без повторного ввода имени', async () => {
  const onLogin = vi.fn()
  render(<EmailLoginForm mode="email" onLogin={onLogin} />)
  await enterCode()
  await waitFor(() => expect(onLogin).toHaveBeenCalledWith(user))
  expect(sendEmailCode).toHaveBeenCalledWith(email, false)
  expect(verifyEmailCode).toHaveBeenCalledWith(email, '01234567')
  expect(finishEmailLogin).toHaveBeenCalledWith('auth-id', undefined)
  expect(pendingEmailLogin()).toBeNull()
})

it('при сбросе просит код и новый PIN, затем открывает прежний профиль', async () => {
  const onLogin = vi.fn()
  resetPinByEmail.mockResolvedValue(user)
  render(<EmailLoginForm mode="reset" onLogin={onLogin} />)
  fill('Электронная почта', email)
  fireEvent.click(button('Отправить код'))
  await screen.findByLabelText('Код из письма')
  fill('Код из письма', '01234567')
  fill('Новый PIN — 4 цифры', '4826')
  fill('Новый PIN еще раз', '4827')
  fireEvent.click(button('Сохранить PIN и войти'))
  expect(await screen.findByRole('alert')).toHaveTextContent('PIN и повтор не совпадают.')
  expect(resetPinByEmail).not.toHaveBeenCalled()
  fill('Новый PIN еще раз', '4826')
  fireEvent.click(button('Сохранить PIN и войти'))
  await waitFor(() => expect(onLogin).toHaveBeenCalledWith(user))
  expect(sendEmailCode).toHaveBeenCalledWith(email, false)
  expect(resetPinByEmail).toHaveBeenCalledWith(email, '01234567', '4826')
  expect(verifyEmailCode).not.toHaveBeenCalled()
})

it('оставляет форму кода на месте, пока профиль загружается', async () => {
  const pending = Promise.withResolvers()
  const onLogin = vi.fn()
  finishEmailLogin.mockReturnValueOnce(pending.promise)
  render(<EmailLoginForm mode="email" onLogin={onLogin} />)
  await enterCode()
  await waitFor(() => expect(finishEmailLogin).toHaveBeenCalled())
  expect(screen.getByLabelText('Код из письма')).toBeDisabled()
  expect(screen.queryByText(/8 цифр|Подожди…/)).toBeNull()
  await act(async () => pending.resolve(user))
  expect(onLogin).toHaveBeenCalledWith(user)
})

it('регистрация спрашивает имя только после подтверждения почты', async () => {
  const onLogin = vi.fn()
  finishEmailLogin.mockResolvedValueOnce(null)
  render(<EmailLoginForm mode="register" onLogin={onLogin} />)
  await enterCode()
  await screen.findByLabelText('Имя в журнале')
  fill('Имя в журнале', ' Женя ')
  fill('Логин (для входа)', ' Zhenya ')
  fill('Новый PIN — 4 цифры', '3842')
  fill('Новый PIN еще раз', '3842')
  fireEvent.click(button('Создать профиль'))
  await waitFor(() => expect(onLogin).toHaveBeenCalledWith(user))
  expect(sendEmailCode).toHaveBeenCalledWith(email, true)
  expect(finishEmailLogin).toHaveBeenLastCalledWith('auth-id', { name: 'Женя', login: 'zhenya', pin: '3842' })
})

it('после потери ответа о создании читает профиль без повторной записи PIN', async () => {
  const onLogin = vi.fn()
  finishEmailLogin.mockResolvedValueOnce(null)
    .mockRejectedValueOnce(Object.assign(new Error('Сбой сети'), { code: 'network' }))
  render(<EmailLoginForm mode="register" onLogin={onLogin} />)
  await enterCode()
  await screen.findByLabelText('Имя в журнале')
  fill('Имя в журнале', 'Женя')
  fill('Логин (для входа)', 'zhenya')
  fill('Новый PIN — 4 цифры', '3842')
  fill('Новый PIN еще раз', '3842')
  fireEvent.click(button('Создать профиль'))
  fireEvent.click(await screen.findByRole('button', { name: 'Продолжить вход' }))
  await waitFor(() => expect(onLogin).toHaveBeenCalledWith(user))
  expect(finishEmailLogin.mock.calls.map(([, credentials]) => credentials)).toEqual([
    undefined, { name: 'Женя', login: 'zhenya', pin: '3842' }, undefined,
  ])
})

it('после сбоя и перезагрузки продолжает ту же подтвержденную сессию', async () => {
  const onLogin = vi.fn()
  finishEmailLogin.mockRejectedValueOnce(new Error('Сбой сети'))
  const view = render(<EmailLoginForm mode="register" onLogin={onLogin} />)
  await enterCode()
  await screen.findByRole('alert')
  expect(pendingEmailLogin()).toBe('register')
  view.unmount()
  render(<EmailLoginForm mode="register" onLogin={onLogin} />)
  fireEvent.click(button('Продолжить вход'))
  await waitFor(() => expect(onLogin).toHaveBeenCalledWith(user))
  expect(verifyEmailCode).toHaveBeenCalledTimes(1)
})

it('при обычном входе без профиля предлагает регистрацию и позволяет выйти', async () => {
  const onBack = vi.fn()
  finishEmailLogin.mockResolvedValueOnce(null)
  render(<EmailLoginForm mode="email" onBack={onBack} />)
  await enterCode()
  await screen.findByText(/еще нет профиля/)
  expect(screen.queryByLabelText('Имя в журнале')).toBeNull()
  fireEvent.click(button('Назад к входу'))
  await waitFor(() => expect(onBack).toHaveBeenCalled())
  expect(cancelEmailLogin).toHaveBeenCalledWith('auth-id')
  expect(pendingEmailLogin()).toBeNull()
})

it('можно изменить адрес, а повторная отправка ограничена таймером', async () => {
  render(<EmailLoginForm mode="register" />)
  fill('Электронная почта', email)
  fireEvent.click(button('Отправить код'))
  await screen.findByLabelText('Код из письма')
  expect(button(/Отправить снова через/).disabled).toBe(true)
  fireEvent.click(button('Изменить почту'))
  fill('Электронная почта', 'other@example.test')
  fireEvent.click(button('Отправить код'))
  expect(await screen.findByRole('status')).toHaveTextContent('other@example.test')
  expect(sendEmailCode).toHaveBeenLastCalledWith('other@example.test', true)
})

it('без сети остается на вводе почты', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  render(<EmailLoginForm mode="email" />)
  fill('Электронная почта', email)
  fireEvent.click(button('Отправить код'))
  expect(await screen.findByRole('alert')).toHaveTextContent('Нет сети')
  expect(sendEmailCode).not.toHaveBeenCalled()
})

it('после минуты кнопка повторной отправки запрашивает новый код', async () => {
  vi.useFakeTimers()
  try {
    render(<EmailLoginForm mode="email" />)
    fill('Электронная почта', email)
    await act(async () => fireEvent.click(button('Отправить код')))
    expect(screen.getByRole('status')).toHaveTextContent('Если на эту почту зарегистрирован аккаунт, придёт письмо с кодом.')
    vi.setSystemTime(Date.now() + 60_000)
    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    await act(async () => fireEvent.click(button('Отправить код снова')))
    expect(sendEmailCode).toHaveBeenCalledTimes(2)
    expect(button(/Отправить снова через/)).toBeDisabled()
  } finally {
    vi.useRealTimers()
  }
})
