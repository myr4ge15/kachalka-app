// ============================================================================
// Вход с сетью (v6.14.0, LoginScreen.submitPin): онлайн экран входа сначала ждет
// Edge auth-login, локальный кэш PIN — только запасной путь, когда сервер недоступен
// (сеть, таймаут, 5xx). «Неверный PIN» и «лок» сервера кэшем не обходятся, иначе
// старый PIN пускал бы после сброса или смены на другом телефоне.
// Остальные спеки входят офлайн и этот путь не видят (покрытие тестами 19.10.2026).
// ============================================================================
import { test, expect } from '@playwright/test'
import { enterPin, fulfillJson, setOnline, switchableOnline, tabbar } from './helpers.js'

const APP = '/kachalka-app/'

// auth-login отвечает status; все прочее к Supabase режем. Возвращает счетчик вызовов.
async function setup(page, context, status, body = {}) {
  const calls = { login: 0 }
  await switchableOnline(context)
  await context.route(/supabase\.co/, (route) => {
    if (/functions\/v1\/auth-login$/.test(route.request().url())) {
      if (route.request().method() !== 'OPTIONS') calls.login++
      return fulfillJson(route, body, status)
    }
    return route.abort()
  })
  await page.goto(APP)
  const user = await page.evaluate(async () => (await import('/kachalka-app/src/test/e2eSeed.js')).seedE2E())
  await page.reload()
  await setOnline(page, true, { fire: false })
  await page.getByRole('button', { name: user.name }).click()
  return { user, calls }
}

test('сервер сказал «неверный PIN» — кэш с этим PIN не пускает', async ({ page, context }) => {
  const { user, calls } = await setup(page, context, 401, { error: 'invalid' })
  await enterPin(page, user.pin) // в кэше устройства этот PIN верный
  await expect(page.getByText('Неверный PIN')).toBeVisible()
  expect(calls.login).toBe(1)
  await expect(tabbar(page)).toHaveCount(0)
})

test('сервер запер вход (429) — понятный текст, кэш не пускает', async ({ page, context }) => {
  const { user } = await setup(page, context, 429, { retry_after: 900 })
  await enterPin(page, user.pin)
  await expect(page.getByText(/Слишком много попыток/)).toBeVisible()
  await expect(tabbar(page)).toHaveCount(0)
})

test('сервер лежит (503) — вход по кэшу PIN, как офлайн', async ({ page, context }) => {
  const { user, calls } = await setup(page, context, 503, { error: 'down' })
  await enterPin(page, user.pin)
  await expect(tabbar(page)).toBeVisible()
  // Сначала ждали сервер (а не кэш сразу); после входа по кэшу сессию добирает фоновый вход.
  expect(calls.login).toBeGreaterThanOrEqual(1)
})

test('сервер лежит, PIN неверный — кэш тоже не пускает', async ({ page, context }) => {
  await setup(page, context, 503, { error: 'down' })
  await enterPin(page, '9999')
  await expect(page.getByText('Неверный PIN')).toBeVisible()
  await expect(tabbar(page)).toHaveCount(0)
})

test('вход во второй профиль в соседней вкладке требует его PIN в первой', async ({ page, context }) => {
  await switchableOnline(context)
  await context.route(/supabase\.co/, (route) => route.abort())
  await page.goto(APP)
  const [first, second] = await page.evaluate(async () => {
    const { seedE2E } = await import('/kachalka-app/src/test/e2eSeed.js')
    const a = await seedE2E()
    const b = await seedE2E({ user: { id: 'e2e-second', name: 'Второй участник', pin: '5678' } })
    return [a, b]
  })
  await page.reload()
  const secondTab = await context.newPage()
  await secondTab.goto(APP)
  await secondTab.getByRole('button', { name: second.name }).waitFor()
  await page.getByRole('button', { name: first.name }).click()
  await enterPin(page, first.pin)
  await expect(tabbar(page)).toBeVisible()
  await secondTab.getByRole('button', { name: second.name }).click()
  await enterPin(secondTab, second.pin)
  await expect(tabbar(secondTab)).toBeVisible()
  await expect(page.getByRole('button', { name: second.name })).toBeVisible()
  await expect(tabbar(page)).toHaveCount(0)
  await expect.poll(() => page.evaluate(async () => (await import('/kachalka-app/src/db/local.js')).db?.name ?? null)).toBeNull()
  await page.getByRole('button', { name: second.name }).click()
  await enterPin(page, second.pin)
  await expect(tabbar(page)).toBeVisible()
  expect(await page.evaluate(async () => (await import('/kachalka-app/src/db/local.js')).db.name)).toBe('gym_app_' + second.id)
})
