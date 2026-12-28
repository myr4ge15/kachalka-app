// «Забыл PIN» (П1, v6.18.0): экран входа → код в Telegram; ссылка #reset=… из бота
// открывает экран нового PIN и сразу исчезает из адреса. Сеть — только подмененный
// Edge pin-reset, остальное к supabase.co режется.
import { test, expect } from '@playwright/test'

const APP = '/kachalka-app/'
const T = 'a_tiNNP3RyzFJHQdG_xlbBkLpflaqExEUJzq2xU0eXo'

test.beforeEach(async ({ context }) => {
  await context.route(/supabase\.co/, async (route) => {
    const req = route.request()
    if (!/functions\/v1\/pin-reset$/.test(req.url())) return route.abort()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } })
    const body = JSON.parse(req.postData() || '{}')
    const json = body.action === 'check' ? { status: 'invalid' } : { id: 'test-request' }
    return route.fulfill({ status: body.action === 'otp_apply' ? 401 : 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(json) })
  })
})

test('экран входа → «Забыл PIN?» → код в Telegram', async ({ page }) => {
  await page.goto(APP)
  await page.getByRole('button', { name: 'Забыл PIN?' }).click()
  await page.getByLabel('Логин').fill('masha')
  await page.getByRole('button', { name: 'Получить код в Telegram' }).click()
  await page.getByLabel('Код из Telegram').fill('001234')
  await page.getByLabel('Новый PIN — 4 цифры').fill('4826')
  await page.getByLabel('Новый PIN еще раз').fill('4826')
  const posted = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/pin-reset'))
  await page.getByRole('button', { name: 'Сменить PIN и войти' }).click()
  expect((await posted).postDataJSON()).toEqual({ action: 'otp_apply', id: 'test-request', code: '001234', pin: '4826' })
  await expect(page.getByText(/Код не подошел/)).toBeVisible()
  await page.getByRole('button', { name: 'Использовать резервный код' }).click()
  await expect(page.getByLabel('Код восстановления')).toBeVisible()
  await page.getByRole('button', { name: 'Назад к входу' }).click()
  await expect(page.getByRole('button', { name: 'Забыл PIN?' })).toBeVisible()
})

test('ссылка #reset=… → экран нового PIN, токен стерт из адреса', async ({ page }) => {
  await page.goto(`${APP}#reset=${T}`)
  await expect(page.getByRole('heading', { name: 'Новый PIN' })).toBeVisible()
  await expect(page.getByText(/устарела/)).toBeVisible()
  expect(page.url()).not.toContain('reset=')
  await page.getByRole('button', { name: 'К входу' }).click()
  await expect(page.getByRole('button', { name: 'Забыл PIN?' })).toBeVisible()
})
