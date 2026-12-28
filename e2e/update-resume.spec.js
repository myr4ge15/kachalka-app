// ============================================================================
// Возврат в приложение при новой версии на сервере (UpdatePrompt → lib/launchUpdate.js
// reloadForUpdatePush, resume). Так нажатие на пуш «Вышла версия» у свернутой PWA на
// iPhone ведет на сплэш обновления, хотя само нажатие приложение не видит (19.10.2026).
//
// Service worker здесь не нужен: ветка возврата смотрит только version.json и
// sessionStorage. В dev-сервере version.json нет (его выпускает сборка) — подменяем.
// Сплэш «Обновляем до v…» после перезагрузки требует SW и проверяется юнитами
// (lib/splashBoot.test.js, lib/launchUpdate.test.js); здесь — что перезагрузка
// случается ровно тогда, когда должна.
// ============================================================================
import { test, expect } from '@playwright/test'
import { seedAndLogin, setOnline, switchableOnline } from './helpers.js'

// Вернуться в приложение: visibilitychange при видимой вкладке (lib/appEvents.js onResume).
async function comeBack(page) {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
}
// Метка в window переживает все, кроме перезагрузки страницы.
const mark = (page) => page.evaluate(() => { window.__e2eMark = 1 })
const reloaded = (page) => page.evaluate(() => window.__e2eMark !== 1)

async function setup(page, context, serverVersion) {
  await switchableOnline(context)
  await context.route(/supabase\.co/, (route) => route.abort())
  await context.route('**/version.json', (route) => {
    const v = serverVersion()
    return v ? route.fulfill({ json: { version: v } }) : route.fulfill({ status: 404, body: '' })
  })
  return seedAndLogin(page)
}

const currentVersion = (page) =>
  page.evaluate(async () => (await import('/kachalka-app/src/lib/appVersion.js')).APP_VERSION)

test('новая версия на сервере — возврат перезагружает приложение, второй раз за сессию — нет', async ({ page, context }) => {
  let server = null
  await setup(page, context, () => server)
  server = '99.0.0'

  await setOnline(page, true, { fire: false })
  await mark(page)
  const load = page.waitForEvent('load')
  await comeBack(page)
  await load
  expect(await reloaded(page)).toBe(true)
  // Адрес без ?push=, флаг «уже перезагружались за эту версию» стоит.
  expect(new URL(page.url()).searchParams.has('push')).toBe(false)
  expect(await page.evaluate(() => sessionStorage.getItem('gym_app_update_resume'))).toBe('99.0.0')
  await expect(page.getByRole('navigation', { name: 'Разделы' })).toBeVisible()

  // Тот же сервер, второй возврат: сплэш уже отпустил внутрь — не держим его снова.
  await setOnline(page, true, { fire: false })
  await mark(page)
  await comeBack(page)
  await page.waitForTimeout(1500)
  expect(await reloaded(page)).toBe(false)
})

test('версия та же или сервер не ответил — остаемся на месте', async ({ page, context }) => {
  let server = null
  await setup(page, context, () => server)
  await setOnline(page, true, { fire: false })

  await mark(page)
  await comeBack(page) // version.json — 404
  await page.waitForTimeout(1500)
  expect(await reloaded(page)).toBe(false)

  server = await currentVersion(page)
  await comeBack(page)
  await page.waitForTimeout(1500)
  expect(await reloaded(page)).toBe(false)
})

test('посреди записи тренировки возврат не перезагружает — черновик цел', async ({ page, context }) => {
  let server = null
  await setup(page, context, () => server)
  server = '99.0.0'

  await page.getByRole('navigation', { name: 'Разделы' }).getByRole('button', { name: 'Тренировки', exact: true }).click()
  await page.getByRole('button', { name: 'Записать тренировку', exact: true }).click()
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.composer)).toBe('1')

  await setOnline(page, true, { fire: false })
  await mark(page)
  await comeBack(page)
  await page.waitForTimeout(1500)
  expect(await reloaded(page)).toBe(false)
  await expect(page.getByRole('button', { name: 'Добавить упражнение' })).toBeVisible()
  // Флаг сессии не тратится: после записи тренировки возврат еще может обновить.
  expect(await page.evaluate(() => sessionStorage.getItem('gym_app_update_resume'))).toBeNull()
})

test('после загрузки целевой версии кольцо гаснет и появляется готовая галочка', async ({ page }) => {
  await page.goto('./')
  const version = await currentVersion(page)
  await page.evaluate((target) => {
    sessionStorage.setItem('gym_app_splash_resume', '1')
    sessionStorage.setItem('gym_app_update_tried', target)
  }, version)
  // Оставляем браузер на первом кадре нового документа до запуска приложения.
  let resume
  const waiting = new Promise(resolve => { resume = resolve })
  await page.route('**/src/main.jsx', async route => { await waiting; await route.continue() })
  await page.reload({ waitUntil: 'commit' })
  try {
    const value = page.locator('#splash-upd-value')
    await expect(value).toBeVisible()
    await expect(value).toHaveText('100%')
    await expect(page.locator('#splash-upd-fill')).toHaveCSS('stroke-dashoffset', '0px')
    const text = await value.boundingBox()
    const ring = await page.locator('.splash-upd-track').boundingBox()
    expect(ring.width - text.width).toBeGreaterThan(14)
    await page.screenshot({ path: 'desk-previews/update-installing.png' })
  } finally {
    resume()
  }
  const status = page.locator('#splash-upd-cap')
  await expect(status).toHaveText('Готово')
  const check = page.locator('.splash-upd-check')
  await expect(check).toHaveCSS('stroke-dashoffset', '0px')
  await expect(page.locator('.splash-upd-ring')).toHaveCSS('opacity', '0')
  await expect(page.locator('.splash-title')).toHaveText('kachalka-app')
  await page.screenshot({ path: 'desk-previews/update-ready.png' })
  await expect(page.locator('#splash')).toHaveCount(0)
})

test('дуга плавно доезжает до 12 часов из разных положений до начала заливки', async ({ page }) => {
  await page.goto('./')
  const results = await page.evaluate(async () => {
    const { splashUpdateUi } = await import('/kachalka-app/src/lib/splashBoot.js')
    const html = await (await fetch(location.href)).text()
    const template = new DOMParser().parseFromString(html, 'text/html').querySelector('#splash')
    const samples = []
    for (const phase of [250, 710, 1050]) {
      document.querySelector('#splash')?.remove()
      const root = template.cloneNode(true)
      document.body.prepend(root)
      const frames = []
      const ui = splashUpdateUi(document, root, { now: () => 0, raf: fn => frames.push(fn) })
      const ring = root.querySelector('.splash-upd-ring')
      const fill = root.querySelector('#splash-upd-fill')
      ui.start('2.3.0')
      const spin = ring.getAnimations()[0]
      await spin.ready
      spin.pause()
      spin.currentTime = phase
      ui.progress({ pct: 0 })
      const before = getComputedStyle(ring).transform
      ui.progress({ pct: 3 })
      const initial = getComputedStyle(ring).transform
      const matrix = new DOMMatrix(before)
      const handoff = new DOMMatrix(initial)
      const jump = Math.hypot(matrix.a - handoff.a, matrix.b - handoff.b)
      frames.shift()(80)
      const middle = getComputedStyle(ring).transform
      const midOffset = parseFloat(getComputedStyle(fill).strokeDashoffset)
      const midValue = root.querySelector('#splash-upd-value').textContent
      frames.shift()(400)
      const after = getComputedStyle(ring).transform
      const topOffset = parseFloat(getComputedStyle(fill).strokeDashoffset)
      for (let t = 416; frames.length && t < 1000; t += 16) frames.shift()(t)
      const start = fill.getPointAtLength(0).matrixTransform(fill.getCTM())
      const center = new DOMPoint(72, 72).matrixTransform(fill.getCTM())
      samples.push({ before, jump, middle, midOffset, midValue, after, topOffset, dx: start.x - center.x, dy: start.y - center.y,
        offset: parseFloat(getComputedStyle(fill).strokeDashoffset) })
    }
    return samples
  })
  expect(new Set(results.map(sample => sample.before)).size).toBe(3)
  for (const sample of results) {
    expect(sample.jump).toBeLessThan(0.0001)
    expect(sample.middle).not.toBe(sample.before)
    expect(sample.midOffset).toBeGreaterThan(76)
    expect(sample.midOffset).toBeLessThan(100)
    expect(sample.midValue).toBe('')
    expect(sample.after).toBe('none')
    expect(sample.topOffset).toBe(100)
    expect(sample.dx).toBeCloseTo(0, 2)
    expect(sample.dy).toBeLessThan(0)
    expect(sample.offset).toBe(97)
  }
})
