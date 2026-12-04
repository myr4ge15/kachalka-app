// @vitest-environment jsdom
// Экран входа (v6.12.0): пикер — только учетки устройства, вход по имени,
// «Забыть на этом устройстве», статус заявки «Запросить доступ». Список участников
// экран больше не запрашивает (кто случайно открыл ссылку, круг не видит).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import LoginScreen from './LoginScreen.jsx'
import * as auth from '../lib/auth.js'
import * as join from '../lib/joinRequest.js'

const build = vi.hoisted(() => ({ beta: false }))
vi.mock('../lib/appVersion.js', () => ({ get IS_BETA() { return build.beta } }))
vi.mock('../db/repo.js', () => ({ getUsers: vi.fn(async () => [{ id: 'u1', name: 'Дима' }, { id: 'u9', name: 'Чужой' }]) }))
vi.mock('../db/local.js', () => ({ migrateLoginZone: vi.fn(async () => {}) }))
vi.mock('../lib/auth.js', () => {
  class LoginError extends Error {
    constructor(code, message, retryAfter = null) { super(message); this.code = code; this.retryAfter = retryAfter }
  }
  return {
    login: vi.fn(),
    loginByName: vi.fn(),
    verifyPinOffline: vi.fn(),
    dropForeignSession: vi.fn(async () => {}),
    rejectCachedPin: vi.fn(async () => {}),
    knownAccounts: vi.fn(),
    forgetAccount: vi.fn(async () => {}),
    requestPinReset: vi.fn(async () => true),
    LoginError,
  }
})
vi.mock('../lib/joinRequest.js', async (orig) => {
  const real = await orig()
  return { ...real, loadPending: vi.fn(() => null), savePending: vi.fn(), clearPending: vi.fn(), pollJoin: vi.fn(), submitJoin: vi.fn() }
})

const DIMA = { id: 'u1', name: 'Дима', role: 'member' }

beforeEach(() => {
  build.beta = false
  vi.mocked(auth.knownAccounts).mockResolvedValue([DIMA])
  vi.mocked(join.loadPending).mockReturnValue(null)
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
})
afterEach(() => vi.clearAllMocks())

const typePin = (digits) => { for (const d of digits) fireEvent.click(screen.getByRole('button', { name: d })) }

describe('LoginScreen', () => {
  it('открывает оба почтовых сценария и сохраняет PIN-вход', async () => {
    build.beta = true
    render(<LoginScreen onLogin={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Войти по почте' }))
    expect(screen.getByRole('heading', { name: 'Войти по почте' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Назад к входу' }))
    fireEvent.click(screen.getByRole('button', { name: 'Создать аккаунт' }))
    expect(screen.getByRole('heading', { name: 'Создать аккаунт' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Назад к входу' }))
    fireEvent.click(screen.getByRole('button', { name: 'Дима' }))
    expect(screen.getByText('Введи PIN')).toBeVisible()
  })

  it('стертая цифра не попадает в отправленный PIN', async () => {
    vi.mocked(auth.login).mockResolvedValueOnce(DIMA)
    render(<LoginScreen onLogin={vi.fn()} />)
    fireEvent.click(await screen.findByText('Дима'))
    typePin('123')
    fireEvent.click(screen.getByRole('button', { name: 'Стереть' }))
    typePin('45')
    await waitFor(() => expect(auth.login).toHaveBeenCalledWith('u1', '1245', expect.objectContaining({ timeoutMs: expect.any(Number) })))
  })

  it('на новом телефоне заявка возвращает к регистрации, а восстановление доступно у PIN', async () => {
    vi.mocked(auth.knownAccounts).mockResolvedValue([])
    render(<LoginScreen onLogin={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Создать аккаунт' }))
    fireEvent.click(screen.getByRole('button', { name: 'Запросить доступ' }))
    fireEvent.click(screen.getByRole('button', { name: 'Назад' }))
    expect(screen.getByRole('heading', { name: 'Создать аккаунт' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Назад к входу' }))
    fireEvent.click(screen.getByRole('button', { name: 'Забыл PIN?' }))
    expect(screen.getByRole('heading', { name: 'Забыл PIN' })).toBeVisible()
  })
  it('пикер показывает только учетки устройства', async () => {
    render(<LoginScreen onLogin={() => {}} />)
    expect(await screen.findByText('Дима')).toBeInTheDocument()
    expect(screen.queryByText('Чужой')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Войти по почте' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Создать аккаунт' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Запросить доступ' })).not.toBeInTheDocument()
    expect(auth.knownAccounts).toHaveBeenCalledWith([{ id: 'u1', name: 'Дима' }, { id: 'u9', name: 'Чужой' }])
  })

  it('учетка устройства онлайн: PIN проверяет сервер, кэш не нужен', async () => {
    vi.mocked(auth.login).mockResolvedValue(DIMA)
    const onLogin = vi.fn()
    render(<LoginScreen onLogin={onLogin} />)
    fireEvent.click(await screen.findByText('Дима'))
    typePin('1234')
    await waitFor(() => expect(onLogin).toHaveBeenCalledWith(DIMA))
    expect(auth.login).toHaveBeenCalledWith('u1', '1234', { timeoutMs: 8000 })
    expect(auth.verifyPinOffline).not.toHaveBeenCalled()
  })

  it('возврат к выбору учетки ждет конца входа и открытия личной базы', async () => {
    const opening = Promise.withResolvers()
    vi.mocked(auth.login).mockResolvedValueOnce(DIMA)
    const onLogin = vi.fn(() => opening.promise)
    render(<LoginScreen onLogin={onLogin} />)
    fireEvent.click(await screen.findByText('Дима'))
    typePin('1234')
    await waitFor(() => expect(onLogin).toHaveBeenCalledWith(DIMA))
    expect(screen.getByRole('button', { name: 'Выбрать другого' })).toBeDisabled()
    opening.reject(new Error('Хранилище недоступно'))
    expect(await screen.findByText(/Хранилище недоступно/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Выбрать другого' })).toBeEnabled()
  })

  it('онлайн, старый PIN из кэша: сервер отказал — приложение НЕ открывается', async () => {
    // ревью 06.10.2026, п. 6: раньше кэш пускал до ответа сервера
    vi.mocked(auth.verifyPinOffline).mockResolvedValue(DIMA)
    const err = new auth.LoginError('invalid', 'Неверный PIN')
    vi.mocked(auth.login).mockRejectedValue(err)
    const onLogin = vi.fn()
    render(<LoginScreen onLogin={onLogin} />)
    fireEvent.click(await screen.findByText('Дима'))
    typePin('1234')
    expect(await screen.findByText('Неверный PIN')).toBeInTheDocument()
    expect(onLogin).not.toHaveBeenCalled()
    expect(auth.verifyPinOffline).not.toHaveBeenCalled()
    expect(auth.rejectCachedPin).toHaveBeenCalledWith('u1', '1234')
  })

  it('онлайн, сервер запер попытки — кэш блокировку не обходит', async () => {
    vi.mocked(auth.verifyPinOffline).mockResolvedValue(DIMA)
    vi.mocked(auth.login).mockRejectedValue(new auth.LoginError('locked', 'x', 900))
    const onLogin = vi.fn()
    render(<LoginScreen onLogin={onLogin} />)
    fireEvent.click(await screen.findByText('Дима'))
    typePin('1234')
    expect(await screen.findByText(/через 15 мин/)).toBeInTheDocument()
    expect(onLogin).not.toHaveBeenCalled()
  })

  it('сервер не ответил (сеть/таймаут) — вход по кэшу, как офлайн', async () => {
    vi.mocked(auth.login).mockRejectedValue(new auth.LoginError('network', 'Нет сети'))
    vi.mocked(auth.verifyPinOffline).mockResolvedValue(DIMA)
    const onLogin = vi.fn()
    render(<LoginScreen onLogin={onLogin} />)
    fireEvent.click(await screen.findByText('Дима'))
    typePin('1234')
    await waitFor(() => expect(onLogin).toHaveBeenCalledWith(DIMA))
    expect(auth.verifyPinOffline).toHaveBeenCalledWith('u1', '1234')
    expect(auth.dropForeignSession).toHaveBeenCalledWith('u1')
  })

  it('офлайн — сразу по кэшу, без запроса', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    vi.mocked(auth.verifyPinOffline).mockResolvedValue(false)
    render(<LoginScreen onLogin={() => {}} />)
    fireEvent.click(await screen.findByText('Дима'))
    typePin('1234')
    expect(await screen.findByText('Неверный PIN')).toBeInTheDocument()
    expect(auth.login).not.toHaveBeenCalled()
  })

  it('новое устройство (никто не входил) — сразу форма имени, вход по имени', async () => {
    vi.mocked(auth.knownAccounts).mockResolvedValue([])
    vi.mocked(auth.loginByName).mockResolvedValue({ id: 'u2', name: 'Анечка (ничего не делала)', role: 'member' })
    const onLogin = vi.fn()
    render(<LoginScreen onLogin={onLogin} />)
    fireEvent.change(await screen.findByLabelText('Логин'), { target: { value: 'анечка' } })
    fireEvent.change(screen.getByLabelText('PIN'), { target: { value: '12a34' } })
    fireEvent.click(screen.getByRole('button', { name: 'Войти' }))
    await waitFor(() => expect(onLogin).toHaveBeenCalled())
    expect(auth.loginByName).toHaveBeenCalledWith('анечка', '1234')
    expect(screen.queryByRole('button', { name: /К списку/ })).not.toBeInTheDocument()
  })

  it('вход по имени: неверно — одна и та же ошибка, PIN очищается', async () => {
    vi.mocked(auth.loginByName).mockRejectedValue(new auth.LoginError('invalid', 'Логин или PIN не подходят'))
    render(<LoginScreen onLogin={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Войти в другую учетку' }))
    fireEvent.change(screen.getByLabelText('Логин'), { target: { value: 'Кто-то' } })
    fireEvent.change(screen.getByLabelText('PIN'), { target: { value: '0000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Войти' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Логин или PIN не подходят')
    expect(screen.getByLabelText('PIN')).toHaveValue('')
  })

  it.each([
    ['   ', '1234', 'Напиши логин.'],
    ['Дима', '123', 'PIN — 4 цифры.'],
  ])('вход с логином %j и PIN %j: ошибка %s без запроса', async (login, pin, message) => {
    vi.mocked(auth.knownAccounts).mockResolvedValue([])
    const onLogin = vi.fn()
    render(<LoginScreen onLogin={onLogin} />)
    fireEvent.change(await screen.findByLabelText('Логин'), { target: { value: login } })
    fireEvent.change(screen.getByLabelText('PIN'), { target: { value: pin } })
    fireEvent.click(screen.getByRole('button', { name: 'Войти' }))
    expect(screen.getByRole('alert')).toHaveTextContent(message)
    expect(auth.loginByName).not.toHaveBeenCalled()
    expect(onLogin).not.toHaveBeenCalled()
  })

  it('вход по логину: повторная отправка до ответа не запускает второй запрос', async () => {
    vi.mocked(auth.knownAccounts).mockResolvedValue([])
    const request = Promise.withResolvers()
    vi.mocked(auth.loginByName).mockReturnValueOnce(request.promise)
    const onLogin = vi.fn()
    render(<LoginScreen onLogin={onLogin} />)
    const login = await screen.findByLabelText('Логин')
    const pin = screen.getByLabelText('PIN')
    fireEvent.change(login, { target: { value: 'дима' } })
    fireEvent.change(pin, { target: { value: '1234' } })
    fireEvent.click(screen.getByRole('button', { name: 'Войти' }))
    const submit = screen.getByRole('button', { name: 'Входим…' })
    expect(submit).toBeDisabled()
    expect(login).toBeDisabled()
    expect(pin).toBeDisabled()
    fireEvent.submit(submit.form)
    expect(auth.loginByName).toHaveBeenCalledTimes(1)
    expect(onLogin).not.toHaveBeenCalled()
    await act(() => request.resolve(DIMA))
    expect(onLogin).toHaveBeenCalledExactlyOnceWith(DIMA)
  })

  it('вход по имени офлайн — сразу понятный отказ, без запроса', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    vi.mocked(auth.knownAccounts).mockResolvedValue([])
    render(<LoginScreen onLogin={() => {}} />)
    fireEvent.change(await screen.findByLabelText('Логин'), { target: { value: 'Дима' } })
    fireEvent.change(screen.getByLabelText('PIN'), { target: { value: '1234' } })
    fireEvent.click(screen.getByRole('button', { name: 'Войти' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/только онлайн/)
    expect(auth.loginByName).not.toHaveBeenCalled()
  })

  it('«Забыть на этом устройстве» — с подтверждением, потом список без учетки', async () => {
    render(<LoginScreen onLogin={() => {}} />)
    fireEvent.click(await screen.findByText('Дима'))
    fireEvent.click(screen.getByRole('button', { name: 'Забыть на этом устройстве' }))
    expect(auth.forgetAccount).not.toHaveBeenCalled()
    vi.mocked(auth.knownAccounts).mockResolvedValue([])
    fireEvent.click(screen.getByRole('button', { name: 'Точно убрать из списка?' }))
    await waitFor(() => expect(auth.forgetAccount).toHaveBeenCalledWith('u1'))
    expect(await screen.findByLabelText('Логин')).toBeInTheDocument()
  })

  it('«Запросить доступ»: форма → заявка отправлена, кнопка исчезает', async () => {
    vi.mocked(join.submitJoin).mockResolvedValue({ id: 'r1', secret: 's', name: 'Вася', at: 1 })
    render(<LoginScreen onLogin={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Создать аккаунт' }))
    fireEvent.click(screen.getByRole('button', { name: 'Запросить доступ' }))
    fireEvent.change(screen.getByLabelText('Как тебя зовут'), { target: { value: 'Вася' } })
    fireEvent.change(screen.getByLabelText('Пара слов о себе'), { target: { value: 'друг Димы' } })
    fireEvent.click(screen.getByRole('button', { name: 'Отправить заявку' }))
    expect(await screen.findByText('Заявка отправлена')).toBeInTheDocument()
    expect(join.submitJoin).toHaveBeenCalledWith({ name: 'Вася', about: 'друг Димы', tg: '', website: '' })
    expect(screen.queryByRole('button', { name: 'Запросить доступ' })).not.toBeInTheDocument()
  })

  it('заявку одобрили — экран отдает токен приглашения и запоминает его', async () => {
    vi.mocked(join.loadPending).mockReturnValue({ id: 'r1', secret: 's', name: 'Вася' })
    vi.mocked(join.pollJoin).mockResolvedValue({ status: 'approved', token: 'TOKEN' })
    const onInvite = vi.fn()
    render(<LoginScreen onLogin={() => {}} onInvite={onInvite} />)
    await waitFor(() => expect(onInvite).toHaveBeenCalledWith('TOKEN'))
    expect(join.savePending).toHaveBeenCalledWith({ id: 'r1', secret: 's', name: 'Вася', token: 'TOKEN' })
    expect(await screen.findByRole('button', { name: 'Зарегистрироваться' })).toBeInTheDocument()
  })

  it('заявку отклонили — сообщение, локальная заявка стерта', async () => {
    vi.mocked(join.loadPending).mockReturnValue({ id: 'r1', secret: 's', name: 'Вася' })
    vi.mocked(join.pollJoin).mockResolvedValue({ status: 'declined' })
    render(<LoginScreen onLogin={() => {}} />)
    expect(await screen.findByText(/не принял заявку/)).toBeInTheDocument()
    expect(join.clearPending).toHaveBeenCalled()
  })

  it('недействительную заявку убирает без приглашения', async () => {
    vi.mocked(join.loadPending).mockReturnValue({ id: 'r1', secret: 's', name: 'Вася' })
    vi.mocked(join.pollJoin).mockResolvedValue({ status: 'invalid' })
    const onInvite = vi.fn()
    render(<LoginScreen onLogin={vi.fn()} onInvite={onInvite} />)
    await waitFor(() => expect(join.clearPending).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'Создать аккаунт' }))
    expect(screen.getByRole('button', { name: 'Запросить доступ' })).toBeInTheDocument()
    expect(onInvite).not.toHaveBeenCalled()
  })

  it('заявка ждет — экран переспрашивает сам и открывает регистрацию без «Проверить»', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      vi.mocked(join.loadPending).mockReturnValue({ id: 'r1', secret: 's', name: 'Вася' })
      vi.mocked(join.pollJoin).mockResolvedValue({ status: 'new' })
      const onInvite = vi.fn()
      render(<LoginScreen onLogin={() => {}} onInvite={onInvite} />)
      expect(await screen.findByText('Заявка отправлена')).toBeInTheDocument()
      await waitFor(() => expect(join.pollJoin).toHaveBeenCalledTimes(1))
      vi.mocked(join.pollJoin).mockResolvedValue({ status: 'approved', token: 'TOKEN' })
      await vi.advanceTimersByTimeAsync(5_000)
      await waitFor(() => expect(onInvite).toHaveBeenCalledWith('TOKEN'))
      expect(join.pollJoin).toHaveBeenCalledTimes(2)
      // Токен получен — дальше не спрашиваем.
      await vi.advanceTimersByTimeAsync(60_000)
      expect(join.pollJoin).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('заявка ждет — при возврате в приложение проверяет сразу', async () => {
    vi.mocked(join.loadPending).mockReturnValue({ id: 'r1', secret: 's', name: 'Вася' })
    vi.mocked(join.pollJoin).mockResolvedValue({ status: 'new' })
    render(<LoginScreen onLogin={() => {}} />)
    expect(await screen.findByText('Заявка отправлена')).toBeInTheDocument()
    await waitFor(() => expect(join.pollJoin).toHaveBeenCalledTimes(1))
    window.dispatchEvent(new Event('focus'))
    await waitFor(() => expect(join.pollJoin).toHaveBeenCalledTimes(2))
  })

  it('«Забыл PIN?» с экрана PIN → ссылка в Telegram (П1)', async () => {
    render(<LoginScreen onLogin={vi.fn()} onInvite={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: /Дима/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Забыл PIN?' }))
    expect(screen.getByRole('heading', { name: 'Забыл PIN' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Логин'), { target: { value: ' Masha ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Прислать ссылку в Telegram' }))
    expect(await screen.findByText(/бот уже прислал ссылку/)).toBeInTheDocument()
    expect(auth.requestPinReset).toHaveBeenCalledWith('masha')
    fireEvent.click(screen.getByRole('button', { name: 'К входу' }))
    expect(await screen.findByRole('button', { name: /Дима/ })).toBeInTheDocument()
  })
})
