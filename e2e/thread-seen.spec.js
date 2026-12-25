import { test, expect } from '@playwright/test'
import { seedAndLogin, switchableOnline, openTab } from './helpers.js'

test('прочтение ветки обновляет колокольчик и сохраняет остальные события', async ({ page, context }) => {
  await switchableOnline(context)
  const me = await seedAndLogin(page)
  await page.evaluate(async id => {
    const { loginDb, db, setMeta } = await import('/kachalka-app/src/db/local.js')
    await loginDb.users.put({ id: 'a', name: 'Анна', sex: 'f' })
    const dt = n => new Date(Date.now() - n * 60000).toISOString()
    const base = { user_id: 'a', name: 'Анна', known: true }
    const post = { user_id: 'a', user_name: 'Анна', performed_at: dt(130), entries: [], reactions: [] }
    await db.feed.bulkPut([
      { ...post, id: 'w1', comments: [
        { id: 'c0', workout_id: 'w1', user_id: id, name: 'Илья', known: true, body: 'Я тоже буду',
          created_at: dt(60), last_reaction_at: dt(5), reactions: { heart: 1 }, like_count: 1 },
        { ...base, id: 'c1', workout_id: 'w1', body: 'Тогда до встречи в зале!', created_at: dt(4), reply_to_user: id, reply_to: 'c0' },
        { ...base, id: 'c2', workout_id: 'w1', body: '@Илья, начнем в десять?', created_at: dt(3), mentioned_me: true },
      ] },
      { ...post, id: 'w2', performed_at: dt(170), comments: [
        { ...base, id: 'c3', workout_id: 'w2', reply_to_user: id, body: 'Спасибо за совет!', created_at: dt(8) },
      ] },
    ])
    await setMeta('cmt_react_' + id, [{ type: 'comment_react', id: 'creact:c0:a', workoutId: 'w1',
      commentId: 'c0', who: 'Анна', whoId: 'a', emoji: '❤️', text: 'Я тоже буду', at: dt(5) }])
  }, me.id)
  await openTab(page, 'Лента')
  const bell = page.getByRole('button', { name: /Уведомления:/ }).first()
  await expect(bell).toHaveAccessibleName(/Уведомления: 4 /)
  await page.getByRole('button', { name: '3 комментария' }).click()
  await expect(page.getByText('Тогда до встречи в зале!')).toBeVisible()
  await page.getByRole('dialog', { name: 'Комментарии' }).getByRole('button', { name: 'закрыть' }).click()
  await expect(bell).toHaveAccessibleName(/Уведомления: 1 /)

  // Другой пользователь ответил уже после закрытия этой ветки.
  await page.evaluate(async () => {
    const { db } = await import('/kachalka-app/src/db/local.js')
    const { comments } = await db.feed.get('w1')
    await db.feed.update('w1', { comments: [...comments, {
      ...comments[1], id: 'c4', created_at: new Date().toISOString(), body: 'Встретимся у входа',
    }] })
  })
  await expect(bell).toHaveAccessibleName(/Уведомления: 2 /)
  await bell.click()
  await expect(page.getByText('2 новых')).toBeVisible()
  await expect(page.locator('.notif.read')).toHaveCount(3)
  await expect(page.locator('.notif.unread')).toHaveText([/Встретимся у входа/, /Спасибо за совет!/])
})
