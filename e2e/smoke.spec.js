// ============================================================================
// Smoke-e2e: единственный сквозной путь, ради которого приложение существует —
// «вход → записать тренировку → она в истории после перезагрузки».
//
// Ловит регрессии, которых не видят юниты и RTL: открытие персональной Dexie на
// входе, монтирование WorkoutScreen внутри HistoryScreen, сохранение через repo
// + очередь, чтение истории из локальной базы после полного рестарта страницы.
//
// Сеть НЕ участвует: navigator.onLine подменен на false (LoginScreen уходит в
// ветку офлайн-сверки PIN, синк не стартует), а любые запросы к supabase.co
// режутся route'ом. Локальное состояние «устройство уже входило» раскладывает
// src/test/e2eSeed.js (грузится в странице через vite dev-сервер).
// ============================================================================
import { test, expect } from '@playwright/test'
import { enterPin, tabbar, openTab, pickerItem, saveButton, seedAndLogin, switchableOnline } from './helpers.js'

// Карточка тренировки в списке: кнопка с названием упражнения (свежая — первая).
const historyCard = (page) => page.getByRole('button').filter({ hasText: EXERCISE }).first()

const APP = '/kachalka-app/'
const EXERCISE = 'Жим лежа (e2e)'
const SECOND_EXERCISE = 'Подтягивания (e2e)'

test('вход → запись тренировки → она в истории после перезагрузки', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-12-04T12:00:00Z'))
  await context.addInitScript(() => {
    Object.defineProperty(window.navigator, 'onLine', { get: () => false, configurable: true })
  })
  await context.route(/supabase\.co/, (route) => route.abort())

  // Первый заход — только чтобы получить страницу с origin'ом (IndexedDB, модули).
  await page.goto(APP)
  const user = await page.evaluate(async () => {
    const seed = await import('/kachalka-app/src/test/e2eSeed.js')
    return seed.seedE2E()
  })
  await page.reload()

  // --- вход по PIN (офлайн-ветка) ------------------------------------------
  await page.getByRole('button', { name: user.name }).click()
  await enterPin(page, user.pin)
  await expect(tabbar(page)).toBeVisible()

  // Исторический подход нужен, чтобы новая запись действительно побила PR и
  // сквозной тест проверил главное событие finish-sheet + переход в Прогресс.
  await page.evaluate(async (userId) => {
    const [{ saveWorkout }, { E2E_EXERCISES }] = await Promise.all([
      import('/kachalka-app/src/db/repo.js'),
      import('/kachalka-app/src/test/e2eSeed.js'),
    ])
    await saveWorkout({
      user_id: userId,
      performed_at: '2026-06-01T12:00:00.000Z',
      entries: [{
        exercise: E2E_EXERCISES[0],
        sets: [{ weight: 50, reps: 8 }],
      }, {
        exercise: E2E_EXERCISES[1],
        sets: [{ weight: -20, reps: 10 }],
      }],
    })
    const { backfillBadges } = await import('/kachalka-app/src/db/badges.js')
    await backfillBadges(userId)
  }, user.id)

  // Навигация должна работать и после таймера автопоказа итогов, а не только
  // когда быстрый Chromium успевает нажать кнопку раньше WebKit.
  await page.waitForTimeout(1500)
  await expect(page.getByRole('dialog', { name: 'Итоги месяца' })).toHaveCount(0)
  // --- запись тренировки ----------------------------------------------------
  await openTab(page, 'Тренировки')
  
  // На мобильном вьюпорте (390x844) новая тренировка — кнопка «+» по центру нижнего
  // меню (v6.0.1; до этого — плавающая .fab). Ищем по доступному имени, а не по
  // классу: разметка кнопки меняется с редизайном, подпись — нет. Десктопная
  // «+ Добавить тренировку» на мобиле скрыта.
  await page.getByRole('button', { name: 'Записать тренировку' }).click()
  
  await page.getByRole('button', { name: 'Добавить упражнение' }).click()
  const search = page.getByRole('textbox', { name: 'Поиск упражнения' })
  await search.fill(EXERCISE)
  await expect(page.getByRole('button', { name: 'Добавить свое упражнение' })).toBeHidden()
  await search.press('Enter')
  await expect(search).not.toBeFocused()
  await pickerItem(page, EXERCISE).click()

  // Второе добавленное упражнение становится активным, первое компактно
  // сворачивается. Тап по сводке возвращает первое без потери значений/состава.
  await page.getByRole('button', { name: 'Добавить упражнение' }).click()
  await pickerItem(page, SECOND_EXERCISE).click()
  await expect(page.locator('.exercise-card--active')).toContainText(SECOND_EXERCISE)
  await expect(page.locator('.exercise-card--compact')).toContainText(EXERCISE)

  const pullupSet = page.locator('.exercise-card--active .set-row')
  // Из предыдущей тренировки подставилась помощь. Сейчас те же 10 раз без нее.
  const assistance = pullupSet.getByLabel('Доп. вес, подход 1')
  await assistance.clear()
  await expect(assistance).toHaveValue('')
  await pullupSet.getByLabel(/^Повторения/).fill('10')

  await page.locator('.exercise-card--compact .exercise-compact-toggle').click()
  await expect(page.locator('.exercise-card--active')).toContainText(EXERCISE)
  await expect(page.locator('.exercise-card--compact')).toContainText(SECOND_EXERCISE)
  await expect.poll(async () => page.locator('.exercise-card--active').evaluate((el) => {
    const rect = el.getBoundingClientRect()
    return Math.abs(rect.top + rect.height / 2 - window.innerHeight / 2)
  })).toBeLessThan(140)

  const benchSet = page.locator('.exercise-card--active .set-row')
  await benchSet.locator('input').first().fill('60')   // вес
  await benchSet.locator('input').nth(1).fill('8')     // повторы

  const start = page.getByLabel('Время начала тренировки')
  await start.fill('23:59')
  await saveButton(page).click()
  await expect(start).toHaveAccessibleDescription(/Начало тренировки в будущем/)
  await expect(benchSet.locator('input').nth(1)).toHaveValue('8')
  await page.locator('.content').evaluate(el => el.scrollTo({ top: 0, behavior: 'instant' }))
  await page.screenshot({ path: 'desk-previews/workout-start.png' })
  await start.fill('07:15')
  await saveButton(page).click()

  // Локальное сохранение сразу показывает итог поверх Истории — сеть выключена.
  await expect(page.getByRole('dialog', { name: 'Тренировка готова' })).toBeVisible()
  await expect(page.getByText('Упражнения').locator('..')).toContainText('2')
  await expect(page.getByText('Подходы').locator('..')).toContainText('2')
  await expect(page.getByText('Тоннаж').locator('..')).toContainText('480 кг')
  await expect(page.getByText('Новые рекорды!')).toBeVisible()
  const records = page.locator('.workout-finish-event.event-pr')
  await expect(records).toContainText('60 кг (было 50 кг)')
  await expect(records).toContainText('10 повт. · свой вес (было 10 повт. · −20 кг)')
  await records.scrollIntoViewIfNeeded()
  await page.screenshot({ path: 'desk-previews/workout-records.png' })
  const finish = page.getByRole('dialog', { name: 'Тренировка готова' })
  const progressButton = finish.getByRole('button', { name: 'Посмотреть прогресс' })
  const awards = finish.getByRole('region', { name: /достижени/i })
  await awards.scrollIntoViewIfNeeded()
  const badgeBox = await awards.boundingBox()
  const progressBox = await progressButton.boundingBox()
  expect(badgeBox.y - (progressBox.y + progressBox.height)).toBeGreaterThanOrEqual(10)
  const scrollBox = await finish.locator('.workout-finish').boundingBox()
  expect(scrollBox.x + scrollBox.width - (badgeBox.x + badgeBox.width)).toBeGreaterThanOrEqual(10)
  await page.screenshot({ path: 'desk-previews/workout-finish-spacing.png' })
  await page.getByRole('button', { name: 'Сохранить как шаблон' }).click()
  await expect(page.locator('.workout-finish-template-msg')).toContainText('Шаблон «Тренировка')
  await page.getByRole('button', { name: 'Посмотреть прогресс' }).click()
  await expect(page.locator('.prog-select')).toHaveValue('e2e-ex-bench')
  await openTab(page, 'Тренировки')

  // Переход из итога закрыл sheet; тренировка в списке на месте.
  const card = historyCard(page)
  await expect(card).toContainText(EXERCISE)
  await expect(card).toContainText('60×8')
  await expect(card).toContainText(SECOND_EXERCISE)
  await expect(card).toContainText('10')

  // --- перезагрузка: данные пережили рестарт (читаются из локальной Dexie) ---
  await page.reload()
  await openTab(page, 'Тренировки')

  const afterReload = historyCard(page)
  await expect(afterReload).toContainText('07:15')
  if (!process.env.CI) await page.screenshot({ path: 'work/fb_c2347e89.png' })
  await expect(afterReload).toContainText(EXERCISE)
  await expect(afterReload).toContainText('60×8')
  await expect(afterReload).toContainText(SECOND_EXERCISE)
  await expect(afterReload).toContainText('2 упр. · 2 подх.')

  // Переход из длинного Профиля по личному рекорду открывает выбранное
  // упражнение и после commit ставит общий .content в начало, а не наследует
  // нижнюю позицию предыдущего экрана.
  await page.getByRole('button', { name: 'Открыть профиль' }).click()
  const content = page.locator('.content')
  await content.evaluate((node) => { node.scrollTop = node.scrollHeight })
  await page.locator('.pr-row').filter({ hasText: EXERCISE }).click()
  await expect(page.locator('.prog-select')).toHaveValue('e2e-ex-bench')
  await expect.poll(() => content.evaluate((node) => node.scrollTop)).toBeLessThan(5)
  await openTab(page, 'Тренировки')

  // Липкая «Сохранить» не должна зависеть от фазы анимации входа экрана: пока
  // .screen-anim анимировала transform, обертка на ~180мс становилась containing
  // block для position:fixed, и бар всплывал в центр, а потом прыгал к низу
  // вьюпорта (видно при переходе «Главная» → новая тренировка, где меняется
  // key={tab}). Замедляем анимацию, чтобы замер гарантированно попал в ее середину,
  // а не гонялся с длительностью. Проверяем ДО перехода на десктопный вьюпорт —
  // там бар уже в потоке (position: static в master-detail).
  const slowAnim = await page.addStyleTag({ content: '.screen-anim { animation-duration: 5s !important; }' })
  await openTab(page, 'Главная')
  await page.getByRole('button', { name: 'Записать тренировку' }).click()
  const saveBar = page.locator('.wk-save-bar')
  await expect(saveBar).toBeVisible()
  const gapFromBottom = await saveBar.evaluate(
    (node) => window.innerHeight - node.getBoundingClientRect().bottom
  )
  expect(gapFromBottom).toBeLessThan(120) // ≈72px над таббаром, а не «в центре»
  // Замедление нужно только для этого замера: дальше 5-секундная анимация экрана
  // делала кнопки «нестабильными» для клика, и под нагрузкой шаг ✕ ниже ловил
  // таймаут (флак, аудит 14.10.2026).
  await slowAnim.evaluate((node) => node.remove())
  await openTab(page, 'Тренировки')

  // Desktop master-detail: список остается слева, справа — тот же композер. Сохраненная
  // тренировка открывается со свернутыми упражнениями (9.2.7), тап раскрывает одно.
  await page.setViewportSize({ width: 1200, height: 900 })
  await afterReload.click()
  await expect(page.locator('.md-list-col')).toBeVisible()
  await expect(page.locator('.exercise-card--active')).toHaveCount(0)
  await expect(page.locator('.exercise-card--compact')).toHaveCount(2)
  await page.locator('.exercise-card--compact').filter({ hasText: EXERCISE }).first().click()
  await expect(page.locator('.exercise-card--active')).toContainText(EXERCISE)
  await expect(page.locator('.exercise-card--compact')).toContainText(SECOND_EXERCISE)

  // Повторное сохранение существующей записи — тихий возврат к списку: итоговый
  // шит принадлежит завершению занятия, а не правке старой записи (v5.12.3).
  await saveButton(page).click()
  await expect(page.getByRole('dialog', { name: 'Тренировка готова' })).toHaveCount(0)
  await expect(historyCard(page)).toContainText('2 упр. · 2 подх.')
  // Список обновляется сразу после записи (useLiveQuery), а возврат к нему — позже, после чтения итога и
  // оценок (WorkoutScreen.save → onBack). Клик в этом окне открывал запись, и запоздалый onBack ее закрывал —
  // тест ждал раскрытое упражнение 30 с (flaky в CI 27.10.2026). Ждем, пока деталь закроется.
  await expect(page.locator('.exercise-card')).toHaveCount(0)

  // --- зоны тапа ✕ удаления подхода (геометрия, юнитам не видна) -----------
  // Отметок выполнения с v6.1.0 нет — подход, которого не было, удаляется ✕.
  // Крестики соседних подходов не имеют права делить межстрочный зазор: тап чуть
  // выше ✕ второго подхода не должен удалить первый. Ничего не сохраняем, это
  // последний шаг сценария.
  // Сохраненная тренировка открывается свернутой (9.2.7) — раскрываем упражнение сами.
  await historyCard(page).click()
  await page.locator('.exercise-card--compact').filter({ hasText: EXERCISE }).first().click()
  await expect(page.locator('.exercise-card--active')).toContainText(EXERCISE)
  await page.getByRole('button', { name: '+ подход (повтор предыдущего)' }).click()
  const removes = page.locator('.exercise-card--active .set-rm')
  await expect(removes).toHaveCount(2)
  const hits = await removes.nth(1).evaluate((node) => {
    const rect = node.getBoundingClientRect()
    const at = (dy) => {
      const el = document.elementFromPoint(rect.x + rect.width / 2, rect.y + dy)
      const rm = el?.closest?.('.set-rm')
      return rm ? [...document.querySelectorAll('.set-rm')].indexOf(rm) : null
    }
    return [at(-6), at(-2), at(rect.height / 2)]
  })
  expect(hits).toEqual([null, null, 1])
})

test('миниатюры PNG и SVG имеют фон списка и видимые линии', async ({ page, context }) => {
  await switchableOnline(context)
  await seedAndLogin(page)
  const names = ['Тяга верхнего блока', 'Сведения в кроссовере', 'Жим лежа на наклонной скамье']
  await page.evaluate(async exercises => {
    const { db } = await import('/kachalka-app/src/db/local.js')
    await db.exercises.bulkPut(exercises.map((name, i) => ({
      id: 'thumb-' + i, name, muscle_group: i ? 'грудь' : 'спина', metric: 'weight',
    })))
  }, names)
  await openTab(page, 'Тренировки')
  await page.getByRole('button', { name: 'Записать тренировку' }).click()
  await page.getByRole('button', { name: 'Добавить упражнение' }).click()
  await page.getByRole('button', { name: 'С картинками' }).click()
  for (const name of names) {
    const img = page.getByRole('button', { name: 'Как выполнять: ' + name }).locator('img')
    await img.scrollIntoViewIfNeeded()
    await img.evaluate(el => el.decode())
    const png = await img.screenshot({ scale: 'css', animations: 'disabled' })
    const pixels = await page.evaluate(async base64 => {
      const shot = new Image()
      shot.src = 'data:image/png;base64,' + base64
      await shot.decode()
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')
      ctx.drawImage(shot, 0, 0)
      const rgba = ctx.getImageData(0, 0, shot.width, shot.height).data
      const bg = getComputedStyle(document.querySelector('.sheet--picker')).backgroundColor.match(/\d+/g).map(Number)
      let paper = 0
      let ink = 0
      for (let i = 0; i < rgba.length; i += 4) {
        if (bg.every((v, c) => Math.abs(rgba[i + c] - v) < 6)) paper++
        if (rgba[i] > 100) ink++
      }
      return { background: paper / (rgba.length / 4), ink }
    }, png.toString('base64'))
    expect(pixels.background, name).toBeGreaterThan(0.5)
    expect(pixels.ink, name).toBeGreaterThan(20)
  }
  await page.screenshot({ path: 'desk-previews/fb_d34c8f34.png' })
})

test('личные достижения выделяют упражнение у полученного значка и цели', async ({ page, context }) => {
  await switchableOnline(context)
  await context.route(/supabase\.co/, route => route.abort())
  const user = await seedAndLogin(page)
  const exerciseName = 'Жим гантелей на наклонной скамье'
  await page.evaluate(async ({ userId, name }) => {
    const { saveWorkout } = await import('/kachalka-app/src/db/repo.js')
    const exercise = { id: 'incline', name, muscle_group: 'грудь', metric: 'weight' }
    for (const [day, weight] of [['01', 15], ['02', 20], ['03', 20]]) {
      await saveWorkout({ user_id: userId, performed_at: `2026-12-${day}T10:00:00Z`, entries: [{ exercise, sets: [{ weight, reps: 8 }] }] })
    }
  }, { userId: user.id, name: exerciseName })
  await page.getByRole('button', { name: 'Открыть профиль' }).click()
  await page.getByRole('button', { name: /Достижения/ }).click()
  for (const title of ['На бис', 'Коронный номер']) {
    const card = page.locator('.ach-badge').filter({ has: page.getByText(title, { exact: true }) })
    const exercise = card.getByText(exerciseName, { exact: true })
    await expect(exercise).toBeVisible()
    const description = await card.locator('.ach-desc').boundingBox()
    expect((await exercise.boundingBox()).y).toBeGreaterThan(description.y + description.height + 4)
    expect(await exercise.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  await page.getByText('Личные достижения', { exact: false }).last().evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }))
  await page.screenshot({ path: 'desk-previews/achievement-exercise.png' })
})
