// @vitest-environment jsdom
// «Забыл PIN» (П1, v6.18.0): код в Telegram и код восстановления.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import ForgotPin from './ForgotPin.jsx'
import * as auth from '../../lib/auth.js'

vi.mock('../../lib/auth.js', () => {
  class LoginError extends Error {
    constructor(code, message, retryAfter = null) { super(message); this.code = code; this.retryAfter = retryAfter }
  }
  return { resetPinByTelegram: vi.fn(), requestPinReset: vi.fn(), resetPinByCode: vi.fn(), createRecoveryCode: vi.fn(), LoginError }
})

const USER = { id: 'u7', name: 'Маша', role: 'member' }
beforeEach(() => Object.defineProperty(navigator, 'onLine', { value: true, configurable: true }))
afterEach(() => vi.clearAllMocks())

function fillCode({ login = 'masha', code = 'abcd efgh jkmn pqrs', pin = '4826', pin2 = '4826' } = {}) {
  fireEvent.change(screen.getByLabelText('Логин'), { target: { value: login } })
  fireEvent.change(screen.getByLabelText('Код восстановления'), { target: { value: code } })
  fireEvent.change(screen.getByLabelText('Новый PIN — 4 цифры'), { target: { value: pin } })
  fireEvent.change(screen.getByLabelText('Новый PIN еще раз'), { target: { value: pin2 } })
}

describe('ForgotPin', () => {
  it('Telegram сохраняет начальные нули и не перевыпускает резервный код', async () => {
    auth.requestPinReset.mockResolvedValueOnce('id1')
    auth.resetPinByTelegram.mockRejectedValueOnce(new auth.LoginError('invalid')).mockResolvedValueOnce(USER)
    const onLogin = vi.fn()
    render(<ForgotPin initialLogin="masha" onLogin={onLogin} />)
    fireEvent.click(screen.getByText('Получить код в Telegram'))
    const field = await screen.findByLabelText('Код из Telegram')
    expect(field.closest('form')).toHaveAttribute('data-pin-recovery')
    expect(screen.getByText(/Отправить снова через/)).toBeDisabled()
    const submit = screen.getByText('Сменить PIN и войти')
    fireEvent.click(submit)
    expect(screen.getByRole('alert')).toHaveTextContent('6 цифр')
    fireEvent.change(field, { target: { value: '001 234' } })
    for (const input of screen.getAllByLabelText(/Новый PIN/)) fireEvent.change(input, { target: { value: '4826' } })
    fireEvent.click(submit)
    expect(await screen.findByRole('alert')).toHaveTextContent('Код не подошел')
    expect(auth.resetPinByTelegram).toHaveBeenCalledWith('id1', '001234', '4826')
    fireEvent.click(submit)
    await vi.waitFor(() => expect(onLogin).toHaveBeenCalledWith(USER))
    expect(auth.createRecoveryCode).not.toHaveBeenCalled()
  })

  it('через минуту можно запросить другой код, поле очищается', async () => {
    vi.useFakeTimers()
    try {
      auth.requestPinReset.mockResolvedValueOnce('id1').mockResolvedValueOnce('id2')
      render(<ForgotPin initialLogin="masha" />)
      await act(async () => { fireEvent.click(screen.getByText('Получить код в Telegram')) })
      fireEvent.change(screen.getByLabelText('Код из Telegram'), { target: { value: '000123' } })
      act(() => vi.advanceTimersByTime(60000))
      await act(async () => { fireEvent.click(screen.getByText('Отправить код снова')) })
      expect(auth.requestPinReset).toHaveBeenCalledTimes(2)
      expect(screen.getByLabelText('Код из Telegram')).toHaveValue('')
      fireEvent.click(screen.getByText('Изменить логин'))
      expect(screen.getByLabelText('Логин')).toHaveValue('masha')
      fireEvent.click(screen.getByText('Уже есть код из Telegram'))
      expect(screen.getByLabelText('Код из Telegram')).toBeVisible()
    } finally { vi.useRealTimers() }
  })

  it('после запроса в Telegram можно выбрать код или вернуться к Telegram', async () => {
    auth.requestPinReset.mockResolvedValueOnce(true)
    render(<ForgotPin initialLogin="masha" onBack={vi.fn()} onLogin={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Получить код в Telegram' }))
    expect(await screen.findByLabelText('Код из Telegram')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Использовать резервный код' }))
    expect(screen.getByLabelText('Код восстановления')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Через Telegram' }))
    expect(screen.getByLabelText('Логин')).toHaveValue('masha')
  })

  it('без сети не отправляет запрос или новый PIN', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    render(<ForgotPin initialLogin="masha" />)
    fireEvent.click(screen.getByText('Получить код в Telegram'))
    expect(screen.getByRole('alert')).toHaveTextContent('Нет сети')
    expect(auth.requestPinReset).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Использовать резервный код'))
    fillCode()
    fireEvent.click(screen.getByText('Сменить PIN и войти'))
    expect(screen.getByRole('alert')).toHaveTextContent('Нет сети')
    expect(auth.resetPinByCode).not.toHaveBeenCalled()
  })

  it('если PIN сменен, а сессия не получена, не предлагает повторять сброс', async () => {
    auth.requestPinReset.mockResolvedValueOnce('id1')
    auth.resetPinByTelegram.mockRejectedValueOnce(new auth.LoginError('reset_login_failed'))
    render(<ForgotPin initialLogin="masha" />)
    fireEvent.click(screen.getByText('Получить код в Telegram'))
    fireEvent.change(await screen.findByLabelText('Код из Telegram'), { target: { value: '123456' } })
    for (const input of screen.getAllByLabelText(/Новый PIN/)) fireEvent.change(input, { target: { value: '4826' } })
    fireEvent.click(screen.getByText('Сменить PIN и войти'))
    expect(await screen.findByRole('alert')).toHaveTextContent('PIN сменен')
    expect(screen.queryByLabelText('Код из Telegram')).toBeNull()
  })

  it('шеврон доступен, если PIN сменен, а журнал не открылся', async () => {
    auth.resetPinByCode.mockResolvedValueOnce(USER)
    auth.createRecoveryCode.mockResolvedValueOnce(null)
    const onBack = vi.fn()
    render(<ForgotPin onBack={onBack} onLogin={vi.fn().mockRejectedValueOnce(new Error())} />)
    fireEvent.click(screen.getByRole('button', { name: 'Использовать резервный код' }))
    fillCode()
    fireEvent.click(screen.getByRole('button', { name: 'Сменить PIN и войти' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('PIN сменен')
    fireEvent.click(screen.getByRole('button', { name: 'Назад к входу' }))
    expect(onBack).toHaveBeenCalledOnce()
  })

  it('пока отправляется код, повторная отправка ничего не делает; неизвестный сбой виден', async () => {
    const request = Promise.withResolvers()
    vi.mocked(auth.requestPinReset).mockReturnValueOnce(request.promise)
    render(<ForgotPin initialLogin="masha" onBack={vi.fn()} onLogin={vi.fn()} />)
    const submit = screen.getByRole('button', { name: 'Получить код в Telegram' })
    fireEvent.click(submit)
    expect(submit).toBeDisabled()
    fireEvent.submit(submit.form)
    expect(auth.requestPinReset).toHaveBeenCalledOnce()
    await act(() => request.reject(new Error('internal')))
    expect(screen.getByRole('alert')).toHaveTextContent(/попробуй/i)
    expect(submit).toBeEnabled()
  })
  it('Telegram: без логина — подсказка; лимит — сколько ждать', async () => {
    render(<ForgotPin onBack={vi.fn()} onLogin={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Получить код в Telegram' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Напиши логин')
    vi.mocked(auth.requestPinReset).mockRejectedValue(new auth.LoginError('locked', 'x', 600))
    fireEvent.change(screen.getByLabelText('Логин'), { target: { value: 'masha' } })
    fireEvent.click(screen.getByRole('button', { name: 'Получить код в Telegram' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('через 10 мин')
  })

  it('код: проверка формы до сети', async () => {
    render(<ForgotPin onBack={vi.fn()} onLogin={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Использовать резервный код' }))
    fillCode({ code: 'abc' })
    fireEvent.click(screen.getByRole('button', { name: 'Сменить PIN и войти' }))
    expect(screen.getByRole('alert')).toHaveTextContent('16 знаков')
    fillCode({ pin: '1234', pin2: '1234' })
    fireEvent.click(screen.getByRole('button', { name: 'Сменить PIN и войти' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Слишком простой')
    fillCode({ pin2: '4827' })
    fireEvent.click(screen.getByRole('button', { name: 'Сменить PIN и войти' }))
    expect(screen.getByRole('alert')).toHaveTextContent('не совпадают')
    expect(auth.resetPinByCode).not.toHaveBeenCalled()
  })

  it('код подошел → новый код один раз → вход', async () => {
    vi.mocked(auth.resetPinByCode).mockResolvedValue(USER)
    vi.mocked(auth.createRecoveryCode).mockResolvedValue('ZZZZ-YYYY-XXXX-WWWW')
    const onLogin = vi.fn()
    render(<ForgotPin initialLogin="masha" onBack={vi.fn()} onLogin={onLogin} />)
    fireEvent.click(screen.getByRole('button', { name: 'Использовать резервный код' }))
    fillCode({ login: ' Masha ' })
    fireEvent.click(screen.getByRole('button', { name: 'Сменить PIN и войти' }))
    expect(await screen.findByTestId('recovery-code')).toHaveTextContent('ZZZZ-YYYY-XXXX-WWWW')
    expect(auth.resetPinByCode).toHaveBeenCalledWith('masha', 'abcd efgh jkmn pqrs', '4826')
    expect(onLogin).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Сохранил, войти' }))
    expect(onLogin).toHaveBeenCalledWith(USER)
  })

  it('новый код не выпустился — вход все равно', async () => {
    vi.mocked(auth.resetPinByCode).mockResolvedValue(USER)
    vi.mocked(auth.createRecoveryCode).mockRejectedValue(new Error('limited'))
    const onLogin = vi.fn()
    render(<ForgotPin onBack={vi.fn()} onLogin={onLogin} />)
    fireEvent.click(screen.getByRole('button', { name: 'Использовать резервный код' }))
    fillCode()
    fireEvent.click(screen.getByRole('button', { name: 'Сменить PIN и войти' }))
    await vi.waitFor(() => expect(onLogin).toHaveBeenCalledWith(USER))
  })

  it('неверный код — понятный текст, форма остается', async () => {
    vi.mocked(auth.resetPinByCode).mockRejectedValue(new auth.LoginError('invalid', 'invalid'))
    render(<ForgotPin onBack={vi.fn()} onLogin={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Использовать резервный код' }))
    fillCode()
    fireEvent.click(screen.getByRole('button', { name: 'Сменить PIN и войти' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Логин или код не подходят')
    expect(screen.getByRole('button', { name: 'Сменить PIN и войти' })).toBeEnabled()
  })
})
