import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, expect } from '@playwright/test'

const exec = promisify(execFile)
const beta = 'https://kachalka-beta.pages.dev'
const backend = 'https://axgzbfxnpaplzahzaxvh.supabase.co'
let stage = 'настройки'

async function mailbox(...args) {
  try {
    const { stdout } = await exec('python3', ['scripts/beta-smoke/mailbox.py', ...args], { timeout: 125_000 })
    return stdout.trim()
  } catch (error) {
    const diagnostic = error.stderr?.trim()
    if (/^IMAP\/OTP: [a-zA-Z0-9 ,:=_-]+$/.test(diagnostic)) console.error(diagnostic)
    throw error
  }
}

async function openJournal(browser, device) {
  const context = await browser.newContext({ viewport: { width: device === 1 ? 390 : 430, height: 844 } })
  try {
    const page = await context.newPage()
    stage = `устройство ${device}: форма входа`
    await page.goto(beta)
    await page.getByRole('button', { name: 'Войти по почте' }).click()
    await page.getByLabel('Электронная почта').fill(process.env.BETA_TEST_EMAIL)
    stage = `устройство ${device}: подключение к IMAP перед запросом`
    const cursor = await mailbox('cursor')
    stage = `устройство ${device}: ответ Supabase на запрос кода`
    const [sent] = await Promise.all([
      page.waitForResponse(r => r.url() === backend + '/auth/v1/otp' && r.request().method() === 'POST'),
      page.getByRole('button', { name: 'Отправить код' }).click(),
    ])
    console.log(`Устройство ${device}: запрос кода вернул HTTP ${sent.status()}.`)
    assert.ok(sent.ok())
    const requestedAt = Date.now()
    stage = `устройство ${device}: поиск свежего письма в ${(process.env.BETA_IMAP_FOLDER || 'INBOX') === 'INBOX' ? 'INBOX' : 'настроенной IMAP-папке'}`
    const code = await mailbox('wait', cursor)
    assert.match(code, /^\d{8}$/)
    stage = `устройство ${device}: подтверждение и открытие профиля`
    await page.getByLabel('Код из письма').fill(code)
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url() === backend + '/functions/v1/auth-email-profile' && r.request().method() === 'POST'),
      page.getByRole('button', { name: 'Подтвердить код' }).click(),
    ])
    assert.ok(response.ok())
    const { profile_id: profileId } = await response.json()
    assert.match(profileId, /^[\da-f-]{36}$/i)
    stage = `устройство ${device}: синхронизация и сверка тренировки`
    await page.getByRole('navigation', { name: 'Разделы' }).getByRole('button', { name: 'Тренировки', exact: true }).click()
    const card = page.locator('button.history-card')
    await expect(card).toHaveCount(1, { timeout: 60_000 })
    await expect(card.locator('.history-ex-sets').first()).toContainText(/\d/)
    const workoutId = await page.evaluate(async id => {
      const name = 'gym_app_' + id
      if (!(await globalThis.indexedDB.databases()).some(database => database.name === name)) return null
      return new Promise((resolve, reject) => {
        const request = globalThis.indexedDB.open(name)
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const keys = db.transaction('workouts').objectStore('workouts').getAllKeys()
          keys.onsuccess = () => { db.close(); resolve(keys.result.length === 1 ? keys.result[0] : null) }
          keys.onerror = () => { db.close(); reject(keys.error) }
        }
      })
    }, profileId)
    assert.match(workoutId, /^[\da-f-]{36}$/i)
    return { requestedAt, journal: { profileId, workoutId, entries: await card.locator('.history-list').innerText() } }
  } finally {
    await context.close()
  }
}

let browser
try {
  for (const key of ['BETA_TEST_EMAIL', 'BETA_IMAP_HOST', 'BETA_IMAP_PASSWORD']) assert.ok(process.env[key])
  browser = await chromium.launch()
  const first = await openJournal(browser, 1)
  await delay(Math.max(0, first.requestedAt + 65_000 - Date.now()))
  const second = await openJournal(browser, 2)
  stage = 'сравнение журналов'
  assert.deepEqual(second.journal, first.journal)
  console.log('Два входа по коду успешны. Профиль, тренировка, упражнения и подходы совпали.')
} catch {
  // Playwright errors can include field values. Keep credentials and journal data out of CI logs.
  console.error('Проверка беты остановилась на этапе «' + stage + '».')
  process.exitCode = 1
} finally {
  await browser?.close()
}
