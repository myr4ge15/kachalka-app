// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import DomainMigration from './DomainMigration.jsx'
import { pagesRoute, prepareDomainMigration } from '../../db/domainMigrationStatus.js'

const build = vi.hoisted(() => ({ IS_BETA: false }))
vi.mock('../../lib/appVersion.js', () => build)
vi.mock('../../db/domainMigrationStatus.js', () => ({
  PAGES_URL: 'https://myr4ge15.github.io/kachalka-app/', pagesRoute: vi.fn(), prepareDomainMigration: vi.fn(),
}))
const replace = vi.fn()
beforeEach(() => {
  vi.resetAllMocks()
  build.IS_BETA = false
  const target = new EventTarget()
  vi.stubGlobal('window', {
    document, location: { protocol: 'https:', hostname: 'kachalka-app.ru', pathname: '/app/', replace },
    addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  })
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  pagesRoute.mockResolvedValue('emergency')
  prepareDomainMigration.mockResolvedValue('ready')
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('переходит только после проверки, повторяет при появлении сети', async () => {
  pagesRoute.mockResolvedValueOnce(null)
  await act(async () => { render(<DomainMigration userId="u" />) })
  expect(prepareDomainMigration).not.toHaveBeenCalled()
  window.dispatchEvent(new Event('online'))
  await waitFor(() => expect(replace).toHaveBeenCalledWith('https://myr4ge15.github.io/kachalka-app/?fallback=1'))
  expect(prepareDomainMigration).toHaveBeenCalledWith('u', 'emergency')
})
it('показывает причину задержки и повторяет при возвращении', async () => {
  prepareDomainMigration.mockResolvedValueOnce('pending').mockRejectedValueOnce(new Error())
  render(<DomainMigration userId="u" />)
  expect(await screen.findByRole('status')).toHaveTextContent('неотправленные изменения')
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Не удалось проверить'))
  expect(replace).not.toHaveBeenCalled()
})
it('не прерывает ввод и не запускает два перехода одновременно', async () => {
  let finish
  prepareDomainMigration.mockReturnValue(new Promise(resolve => { finish = resolve }))
  render(<DomainMigration userId="u" />)
  await waitFor(() => expect(prepareDomainMigration).toHaveBeenCalledOnce())
  window.dispatchEvent(new Event('online'))
  window.dispatchEvent(new Event('keydown'))
  await act(async () => finish('ready'))
  expect(pagesRoute).toHaveBeenCalledOnce()
  expect(replace).not.toHaveBeenCalled()
})
it('не уходит после закрытия компонента или поверх диалога', async () => {
  const view = render(<><section role="dialog" /><DomainMigration userId="u" /></>)
  expect(pagesRoute).not.toHaveBeenCalled()
  view.unmount()
  render(<DomainMigration userId="u" />).unmount()
  await act(async () => {})
  expect(prepareDomainMigration).not.toHaveBeenCalled()
})
it('на резервном адресе не предлагает немедленный возврат', () => {
  Object.assign(window.location, { hostname: 'myr4ge15.github.io', pathname: '/kachalka-app/', search: '?fallback=1' })
  render(<DomainMigration userId="u" phase="retire" />)
  expect(pagesRoute).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
})
it.each([['managed', 'Плановый переезд'], ['emergency', 'Аварийный переход']])('проверка %s на бете не меняет адрес', async (route, text) => {
  build.IS_BETA = true
  window.location.hostname = 'kachalka-beta.pages.dev'
  const view = render(<DomainMigration userId="u" />)
  expect(pagesRoute).not.toHaveBeenCalled()
  window.location.search = '?check-pages=1'
  pagesRoute.mockResolvedValue(route)
  view.rerender(<DomainMigration userId="u" />)
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(text))
  expect(replace).not.toHaveBeenCalled()
})

function openCheck() {
  build.IS_BETA = true
  window.location.search = '?check-pages=1'
  return render(<><section role="dialog" /><DomainMigration userId="u" /></>)
}

it('показывает этапы сразу, сохраняет результат при касании и открытом диалоге', async () => {
  let resume
  pagesRoute.mockImplementationOnce((_, progress) => {
    progress('pages')
    return new Promise(resolve => { resume = resolve })
  })
  prepareDomainMigration.mockImplementationOnce((_, route, progress) => {
    progress('confirm')
    return new Promise(resolve => { resume = resolve })
  })
  openCheck()
  const status = screen.getByRole('status')
  expect(status).toHaveTextContent('Проверяем вход')
  const retry = screen.getByRole('button', { name: 'Проверить еще раз' })
  expect(retry).toBeDisabled()
  await waitFor(() => expect(status).toHaveTextContent('доступность GitHub Pages'))
  window.dispatchEvent(new Event('pointerdown'))
  await act(async () => resume('emergency'))
  expect(status).toHaveTextContent('ждем подтверждения')
  await act(async () => resume('ready'))
  expect(status).toHaveTextContent('Аварийный переход проверен')
  expect(retry).toBeEnabled()
  expect(replace).not.toHaveBeenCalled()
})
it('после ошибки можно повторить проверку, причина видна для каждого этапа', async () => {
  pagesRoute.mockImplementationOnce((_, progress) => { progress('route'); return null })
  prepareDomainMigration.mockResolvedValueOnce('draft').mockRejectedValueOnce(new Error())
  openCheck()
  const retry = screen.getByRole('button')
  for (const text of ['получить режим переезда', 'текущую тренировку', 'проверить данные на устройстве']) {
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(text))
    fireEvent.click(retry)
  }
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Аварийный переход проверен'))
  expect(replace).not.toHaveBeenCalled()
})
it('офлайн сообщает о необходимости сети', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  openCheck()
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Нужен интернет'))
  expect(pagesRoute).not.toHaveBeenCalled()
})
it('после ухода со страницы не начинает синхронизацию', async () => {
  let resolve
  pagesRoute.mockReturnValue(new Promise(done => { resolve = done }))
  const view = openCheck()
  await waitFor(() => expect(pagesRoute).toHaveBeenCalledOnce())
  view.unmount()
  await act(async () => resolve('emergency'))
  expect(prepareDomainMigration).not.toHaveBeenCalled()
})
