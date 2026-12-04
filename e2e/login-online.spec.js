// ============================================================================
// Вход с сетью (v6.14.0, LoginScreen.submitPin): онлайн экран входа сначала ждет
// Edge auth-login, локальный кэш PIN — только запасной путь, когда сервер недоступен
// (сеть, таймаут, 5xx). «Неверный PIN» и «лок» сервера кэшем не обходятся, иначе
// старый PIN пускал бы после сброса или смены на другом телефоне.
// Остальные спеки входят офлайн и этот путь не видят (покрытие тестами 19.10.2026).
// ============================================================================
import { test, expect } from '@playwright/test'
import { pbkdf2Sync } from 'node:crypto'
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

async function setupEmailProfile(context, existingProfile = false) {
  const authId = '11111111-1111-4111-8111-111111111111'
  const profileId = '22222222-2222-4222-8222-222222222222'
  const email = 'member@example.test'
  const calls = []
  let enrolled = null
  const metadata = { app_user_id: profileId, session_epoch: 1 }
  const user = { id: profileId, name: 'Женя', role: 'member', emailLogin: true }
  function session(appMetadata) {
    const expiresAt = Math.round(Date.now() / 1000) + 3600
    const claims = Buffer.from(JSON.stringify({ sub: authId, exp: expiresAt, app_metadata: appMetadata })).toString('base64url')
    return {
      access_token: 'eyJhbGciOiJIUzI1NiJ9.' + claims + '.c2ln',
      refresh_token: 'synthetic-refresh',
      expires_at: expiresAt,
      expires_in: 3600,
      token_type: 'bearer',
      user: { id: authId, aud: 'authenticated', email, app_metadata: appMetadata, user_metadata: {} },
    }
  }
  await context.route(/supabase\.co/, (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (request.method() === 'OPTIONS') return fulfillJson(route, {})
    if (path === '/auth/v1/otp') {
      calls.push(['otp', request.postDataJSON().create_user])
      return fulfillJson(route, {})
    }
    if (path === '/auth/v1/verify') {
      calls.push(['verify', request.postDataJSON().token])
      return fulfillJson(route, session({}))
    }
    if (path === '/functions/v1/auth-email-profile') {
      const { name, login, pin } = request.postDataJSON()
      if (login) {
        const salt = 'b'.repeat(32)
        const hash = pbkdf2Sync(pin, Buffer.from(salt, 'hex'), 100000, 32, 'sha256').toString('hex')
        enrolled = { login, pin, verifier: { pin_hash: hash, pin_salt: salt } }
      }
      calls.push(['profile', name ?? null])
      if (!existingProfile && !enrolled) return fulfillJson(route, { status: 'needs_name' })
      return fulfillJson(route, {
        status: 'ready', profile_id: profileId, refresh_required: !login || !!name,
        ...(login && { verifier: enrolled.verifier }),
      })
    }
    if (path === '/rest/v1/rpc/my_email_pin_login') return fulfillJson(route, enrolled?.login ?? null)
    if (path === '/rest/v1/rpc/set_my_login') {
      enrolled.login = request.postDataJSON().p_login
      return fulfillJson(route, 'ok')
    }
    if (path === '/functions/v1/auth-set-pin') {
      const { current_pin, new_pin } = request.postDataJSON()
      if (current_pin !== enrolled.pin) return fulfillJson(route, { error: 'invalid_credentials' }, 401)
      enrolled.pin = new_pin
      enrolled.verifier.pin_hash = pbkdf2Sync(new_pin, Buffer.from(enrolled.verifier.pin_salt, 'hex'), 100000, 32, 'sha256').toString('hex')
      metadata.session_epoch++
      return fulfillJson(route, { ok: true, session: session(metadata), ...enrolled.verifier })
    }
    if (path === '/auth/v1/user') return fulfillJson(route, session(metadata).user)
    if (path === '/functions/v1/auth-login') {
      const { name, pin } = request.postDataJSON()
      if (!enrolled || name !== enrolled.login || pin !== enrolled.pin) return fulfillJson(route, {}, 401)
      calls.push(['pin', name])
      return fulfillJson(route, { user, session: session(metadata), ...enrolled.verifier })
    }
    if (path === '/auth/v1/token') {
      calls.push(['refresh'])
      return fulfillJson(route, session(metadata))
    }
    if (path === '/rest/v1/rpc/app_uid') return fulfillJson(route, profileId)
    if (path === '/rest/v1/users') return fulfillJson(route, { id: profileId, name: 'Женя', role: 'member' })
    return fulfillJson(route, [])
  })
  return { email, calls, profileId }
}

async function submitEmailCode(page, action, email) {
  await page.goto(APP)
  await page.getByRole('button', { name: action }).click()
  await page.getByLabel('Электронная почта').fill(email)
  await page.getByRole('button', { name: 'Отправить код' }).click()
  await page.getByLabel('Код из письма').fill('01234567')
  await page.getByRole('button', { name: 'Подтвердить код' }).click()
}

test.describe('почтовый вход', () => {
  test('старая почтовая учетка добавляет PIN и снова открывает журнал с прежней тренировкой', async ({ page, context }) => {
    test.slow() // Два полных входа и проверка настроек в каждой сессии.
    const { email, calls, profileId } = await setupEmailProfile(context, true)
    const recap = page.getByRole('dialog').filter({ hasText: 'Итоги месяца' })
    await page.addLocatorHandler(recap, () => recap.getByRole('button', { name: 'Готово' }).click())
    await submitEmailCode(page, 'Войти по почте', email)
    await expect(tabbar(page)).toBeVisible()
    const workout = await page.evaluate(async id => {
      const { db } = await import('/kachalka-app/src/db/local.js')
      const stamp = new Date().toISOString()
      const row = { id: crypto.randomUUID(), user_id: id, performed_at: stamp, created_at: stamp, updated_at: stamp, entries: [], _dirty: true }
      await db.workouts.put(row)
      return row.id
    }, profileId)
    await page.getByRole('button', { name: 'Открыть профиль' }).click()
    await page.getByRole('button', { name: 'Настройки', exact: true }).click()
    await page.getByRole('button', { name: /Вход по логину и PIN/ }).click()
    await page.getByLabel('Логин (для входа)').fill('zhenya')
    await page.getByLabel('Новый PIN — 4 цифры').fill('3842')
    await page.getByLabel('Новый PIN еще раз').fill('3842')
    await page.getByRole('button', { name: 'Сохранить логин и PIN' }).click()
    await expect(page.getByText('Настроен · zhenya')).toBeVisible()
    const settingsRow = page.getByRole('button', { name: /Вход по логину и PIN/ })
    await settingsRow.click()
    await page.getByRole('button', { name: /Сменить логин для входа/ }).click()
    await page.getByLabel('Новый логин').fill('zhenya2')
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await expect(page.getByText('Текущий логин: zhenya2')).toBeVisible()
    await page.getByRole('button', { name: 'Сменить PIN', exact: true }).click()
    await page.getByLabel('Текущий PIN').fill('3842')
    await page.getByLabel('Новый PIN', { exact: true }).fill('7429')
    await page.getByLabel('Повтор нового PIN').fill('7429')
    await page.getByRole('button', { name: 'Сменить PIN', exact: true }).click()
    await expect(page.getByLabel('Текущий PIN')).toHaveCount(0)
    await settingsRow.click()
    await expect(settingsRow).toHaveAttribute('aria-expanded', 'false')
    // Новая сессия приложения. Персональная IndexedDB устройства остается на месте.
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
    await page.reload()
    await page.getByRole('button', { name: 'Войти в другую учетку' }).click()
    await page.getByLabel('Логин', { exact: true }).fill('zhenya2')
    await page.getByLabel('PIN', { exact: true }).fill('7429')
    await page.getByRole('button', { name: 'Войти', exact: true }).click()
    await expect(tabbar(page)).toBeVisible()
    expect(calls).toContainEqual(['pin', 'zhenya2'])
    expect(await page.evaluate(async id => {
      const { getWorkout } = await import('/kachalka-app/src/db/repo.js')
      return (await getWorkout(id))?.user_id
    }, workout)).toBe(profileId)
    await page.getByRole('button', { name: 'Открыть профиль' }).click()
    await page.getByRole('button', { name: 'Настройки', exact: true }).click()
    await settingsRow.click()
    await expect(page.getByText('Текущий логин: zhenya2', { exact: true })).toBeVisible()
  })
  test('новая регистрация открывает пустой журнал', async ({ page, context }) => {
    const { email, calls } = await setupEmailProfile(context)
    await submitEmailCode(page, 'Создать аккаунт', email)
    await page.getByLabel('Имя в журнале').fill('Женя')
    await page.getByLabel('Логин (для входа)').fill('zhenya')
    await page.getByLabel('Новый PIN — 4 цифры').fill('3842')
    await page.getByLabel('Новый PIN еще раз').fill('3842')
    await page.getByRole('button', { name: 'Создать профиль' }).click()
    await expect(page.getByRole('button', { name: 'Записать первую тренировку' })).toBeVisible()
    expect(calls).toEqual([['otp', true], ['verify', '01234567'], ['profile', null], ['profile', 'Женя'], ['refresh']])
  })

  for (const action of ['Создать аккаунт', 'Войти по почте']) {
    test(`существующий профиль через «${action}» открывается без ввода имени`, async ({ page, context }) => {
      const { email, calls } = await setupEmailProfile(context, true)
      await submitEmailCode(page, action, email)
      await expect(tabbar(page)).toBeVisible()
      expect(calls).toEqual([['otp', action === 'Создать аккаунт'], ['verify', '01234567'], ['profile', null], ['refresh']])
    })
  }

  test('вход с новым адресом и отклонённым кодом оставляет журнал закрытым', async ({ page, context }) => {
    const calls = []
    await context.route(/supabase\.co/, route => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (request.method() === 'OPTIONS') return fulfillJson(route, {})
      if (path === '/auth/v1/otp') {
        calls.push(['otp', request.postDataJSON().create_user])
        return fulfillJson(route, { error_code: 'otp_disabled', message: 'Signups not allowed for otp' }, 422)
      }
      if (path === '/auth/v1/verify') {
        calls.push(['verify'])
        return fulfillJson(route, { error_code: 'otp_expired', message: 'Invalid or expired code' }, 403)
      }
      if (path === '/functions/v1/auth-email-profile') calls.push(['profile'])
      return fulfillJson(route, [])
    })
    await submitEmailCode(page, 'Войти по почте', 'new@example.test')
    await expect(page.getByText('Код не подошел или истек. Запроси новый код.')).toBeVisible()
    await expect(page.getByLabel('Имя в журнале')).toHaveCount(0)
    await expect(tabbar(page)).toHaveCount(0)
    expect(calls).toEqual([['otp', false], ['verify']])
  })
})
