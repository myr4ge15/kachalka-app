import { expect, test } from '@playwright/test'

test.use({ hasTouch: true, viewport: { width: 360, height: 640 } })

test('действия длинного комментария доступны для тапа до и после поворота телефона', async ({ page }) => {
  await page.route(/supabase\.co/, (route) => route.abort())
  await page.goto('/kachalka-app/')
  await page.evaluate(async () => {
    const { default: React } = await import('/kachalka-app/node_modules/.vite/deps/react.js')
    const { default: ReactDOM } = await import('/kachalka-app/node_modules/.vite/deps/react-dom_client.js')
    const { default: CommentMenu } = await import('/kachalka-app/src/components/social/CommentMenu.jsx')
    const host = document.createElement('div')
    host.className = 'sheet cm-sheet'
    host.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;max-height:none;z-index:250'
    const bubble = document.createElement('div')
    bubble.className = 'cm-bub cm-text'
    bubble.textContent = Array(40).fill('Строка').join('\n')
    host.append(bubble)
    document.body.append(host)
    const mount = document.createElement('div')
    host.append(mount)
    const actions = ['Ответить', 'Копировать'].map((label) => ({ key: label, label, onSelect: () => { host.dataset.picked = label } }))
    const reactions = { onPick: kind => { host.dataset.picked = kind } }
    ReactDOM.createRoot(mount).render(React.createElement(CommentMenu, { anchor: bubble, actions, reactions }))
  })
  const copy = page.getByRole('menuitem', { name: 'Копировать' })
  const fire = page.getByRole('button', { name: 'Огонь' })
  const sheet = page.locator('.sheet.cm-sheet')
  for (const size of [{ width: 360, height: 640 }, { width: 740, height: 360 }]) {
    await page.setViewportSize(size)
    // Имитируем прокрутку внешнего листа за фокусом при повороте Chromium.
    // У длинного комментария содержимое выше листа в обеих ориентациях.
    await sheet.evaluate(el => { el.scrollTop = el.scrollHeight })
    await expect(copy).toBeInViewport({ ratio: 1 })
    await expect(fire).toBeInViewport({ ratio: 1 })
    await fire.tap()
    await expect(sheet).toHaveAttribute('data-picked', 'fire')
    await copy.tap()
    await expect(sheet).toHaveAttribute('data-picked', 'Копировать')
  }
})

test('реакция выше последнего сообщения сохраняет конец ветки, но не уводит из середины', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 393, height: 793 })
  await page.route(/supabase\.co/, route => route.abort())
  await page.route('**/src/db/comments.js*', async route => {
    const response = await route.fetch()
    const body = (await response.text()).replace('export async function setCommentReaction(', 'async function originalReaction(')
    await route.fulfill({ response, body: body + '\nexport function setCommentReaction() { return new Promise(() => {}) }' })
  })
  await page.goto('/kachalka-app/')
  await page.evaluate(async () => {
    const { default: React } = await import('/kachalka-app/node_modules/.vite/deps/react.js')
    const { default: ReactDOM } = await import('/kachalka-app/node_modules/.vite/deps/react-dom_client.js')
    const { default: Thread } = await import('/kachalka-app/src/components/social/CommentThread.jsx')
    const { default: Sheet } = await import('/kachalka-app/src/components/ui/SheetDialog.jsx')
    const lines = ['Как прошла тренировка?', 'Сегодня попробовал новый хват.', 'И как ощущения?', 'Спина хорошо включилась!', 'Сколько подходов сделал?', 'Четыре по восемь.', 'С хорошим запасом 💪', 'В следующий раз добавлю вес.', 'Увидимся в субботу?', 'Да, к десяти буду!']
    const comments = [...lines, ...lines].map((body, i) => ({
      id: String(i), body, name: i % 2 ? 'Илья' : 'Анна', user_id: i % 2 ? 'me' : 'a',
      known: false, created_at: new Date(Date.now() - (20 - i) * 60000).toISOString(),
    }))
    const h = React.createElement
    const root = ReactDOM.createRoot(document.body.appendChild(document.createElement('div')))
    const mountFoot = el => { if (el) queueMicrotask(() => render(el)) }
    function render(foot) {
      root.render(h(Sheet, { title: 'Комментарии', className: 'cm-sheet' },
        h('div', { className: 'sheet-scroll', 'data-sheet-bounce': '' },
          h(Thread, { comments, open: true, me: { id: 'me' }, ownerId: 'a', composeHost: foot })),
        h('div', { className: 'cm-foot', ref: mountFoot })))
    }
    render(null)
  })
  const sheet = page.getByRole('dialog', { name: 'Комментарии' })
  await expect(sheet.getByRole('textbox')).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  const scroll = sheet.locator('.sheet-scroll')
  await scroll.evaluate(el => { el.scrollTop = el.scrollHeight })
  const gap = () => scroll.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)
  const upper = sheet.getByText('С хорошим запасом 💪').last()
  await upper.dblclick()
  await expect(sheet.locator('.cm-like.on')).toHaveCount(1)
  await expect.poll(gap).toBeLessThanOrEqual(1)
  await page.screenshot({ path: testInfo.outputPath('reaction.png') })
  await testInfo.attach('reaction', { path: testInfo.outputPath('reaction.png') })
  await sheet.getByRole('button', { name: 'Профиль: Анна' }).last().click()
  const profile = page.getByRole('dialog', { name: 'Профиль' })
  await expect(profile.getByRole('button', { name: '+ В друзья' })).toBeVisible()
  await profile.getByRole('button', { name: 'закрыть' }).click()
  await scroll.evaluate(el => { el.scrollTop = 250 })
  await sheet.getByText('С хорошим запасом 💪').first().dblclick()
  await expect(sheet.locator('.cm-like.on')).toHaveCount(2)
  expect(await gap()).toBeGreaterThan(50)
})
