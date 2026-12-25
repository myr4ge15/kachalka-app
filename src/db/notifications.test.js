// Интеграционные тесты db-обвязки уведомлений (db/notifications.js) на реальном
// Dexie поверх fake-indexeddb. Чистые алгоритмы (records.js/notifFilter.js) уже
// покрыты отдельно — здесь проверяем именно ОРКЕСТРАЦИЮ: чтение истории/целей из
// базы, детект рекордов/целей при сохранении (с записью achievedAt) и водяной
// знак «прочитано». Фокус — то, что пользователь видит на колокольчике и в тостах.
import 'fake-indexeddb/auto' // ПЕРВЫМ: ставит глобальный indexedDB до Dexie-модулей
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { openUserDb, closeUserDb, db, loginDb, setMeta } from './local.js'
import { VIEW_ALL_KEY } from '../lib/viewAll.js'
import { uniqueUserId } from '../test/idbHarness.js'
import { markThreadSeen } from './comments.js'
import { getUserMetaState, readSyncedMeta } from './userMeta.js'
import { saveWorkout } from './repo.js'
import {
  readGoals, writeGoals,
  getNotifications, getSeenAt, countUnread, markAllSeen,
  detectNewPrsOnSave, detectGoalReachedOnSave,
} from './notifications.js'

const bench = { id: 'ex_bench', name: 'Жим лежа', muscle_group: 'грудь', is_bench_lift: true, metric: 'weight' }
const entry = (ex, sets) => ({ exercise: ex, sets })
const wk = (userId, at, sets) =>
  saveWorkout({ user_id: userId, performed_at: at, entries: [entry(bench, sets)] })

let userId
beforeEach(async () => {
  userId = uniqueUserId()
  await openUserDb(userId)
})
afterEach(async () => {
  await closeUserDb()
})

describe('readGoals / writeGoals', () => {
  it('цель на повторы достигается при переходе через порог, удаленная цель не восстанавливается', async () => {
    const pullup = { id: 'pullup', name: 'Подтягивания', metric: 'reps', muscle_group: 'спина' }
    const save = (performed_at, reps) => saveWorkout({
      user_id: userId, performed_at, entries: [entry(pullup, [{ weight: 0, reps }])],
    })
    await writeGoals(userId, [
      { exerciseId: pullup.id, metric: 'reps', targetWeight: 10 },
      { exerciseId: 'old', metric: 'time', targetWeight: 60, _deleted: true },
    ])
    await save('2026-01-01', 8)
    const id = await save('2026-02-01', 10)
    expect(await detectGoalReachedOnSave(userId, id)).toEqual([
      expect.objectContaining({ exerciseId: pullup.id, metric: 'reps', value: 10 }),
    ])
    expect(await readGoals(userId)).toEqual(expect.arrayContaining([
      expect.objectContaining({ exerciseId: pullup.id, achievedAt: expect.any(String) }),
    ]))
  })
  it('нет цели → пустой массив', async () => {
    expect(await readGoals(userId)).toEqual([])
  })

  it('легаси одиночный объект без metric → массив с metric="weight"', async () => {
    // Пишем «толстый» старый формат напрямую в meta через writeGoals-обход:
    // старое значение — одиночный объект цели (до мульти-целей).
    const { setMeta } = await import('./local.js')
    const { goalKey } = await import('./notifications.js')
    await setMeta(goalKey(userId), {
      exerciseId: 'ex_bench', exerciseName: 'Жим', targetWeight: 120, achievedAt: null,
    })
    const goals = await readGoals(userId)
    expect(goals).toHaveLength(1)
    expect(goals[0]).toMatchObject({ exerciseId: 'ex_bench', metric: 'weight', targetWeight: 120 })
  })

  it('массив сохраняется и читается без изменений', async () => {
    const g = [{ exerciseId: 'ex_bench', exerciseName: 'Жим', metric: 'weight', targetWeight: 100, achievedAt: null }]
    await writeGoals(userId, g)
    expect(await readGoals(userId)).toEqual(g)
  })
})

describe('detectNewPrsOnSave', () => {
  it('превышение прежнего максимума этой тренировкой → рекорд', async () => {
    await wk(userId, '2026-01-01', [{ weight: 80, reps: 5 }])
    const wId = await wk(userId, '2026-02-01', [{ weight: 90, reps: 5 }])
    const prs = await detectNewPrsOnSave(userId, wId)
    expect(prs).toHaveLength(1)
    expect(prs[0]).toMatchObject({ exerciseId: 'ex_bench', metric: 'weight', value: 90, prev: 80 })
  })

  it('первый замер по упражнению рекордом не считается (prev=0)', async () => {
    const wId = await wk(userId, '2026-01-01', [{ weight: 80, reps: 5 }])
    expect(await detectNewPrsOnSave(userId, wId)).toEqual([])
  })

  it('более слабая тренировка на фоне лучшей — не рекорд', async () => {
    const weak = await wk(userId, '2026-01-01', [{ weight: 80, reps: 5 }])
    await wk(userId, '2026-02-01', [{ weight: 90, reps: 5 }])
    expect(await detectNewPrsOnSave(userId, weak)).toEqual([])
  })

  it('несуществующий id тренировки → пусто', async () => {
    await wk(userId, '2026-01-01', [{ weight: 80, reps: 5 }])
    expect(await detectNewPrsOnSave(userId, 'no_such')).toEqual([])
  })
})

describe('detectGoalReachedOnSave', () => {
  const goal = (over = {}) => ([{
    exerciseId: 'ex_bench', exerciseName: 'Жим', metric: 'weight',
    targetWeight: 100, achievedAt: null, ...over,
  }])

  it('весовая цель достигнута этой тренировкой → возвращает и штампует achievedAt', async () => {
    await writeGoals(userId, goal())
    const wId = await wk(userId, '2026-02-01', [{ weight: 100, reps: 5 }])
    const reached = await detectGoalReachedOnSave(userId, wId)
    expect(reached).toHaveLength(1)
    expect(reached[0]).toMatchObject({
      exerciseId: 'ex_bench',
      name: 'Жим',
      metric: 'weight',
      value: 100,
    })
    // achievedAt проставлен в самой цели (дедуп)
    const after = await readGoals(userId)
    expect(after[0].achievedAt).toBeTruthy()
  })

  it('уже достигнутая цель повторно не сообщается', async () => {
    await writeGoals(userId, goal({ achievedAt: '2026-01-01T00:00:00.000Z' }))
    const wId = await wk(userId, '2026-02-01', [{ weight: 105, reps: 5 }])
    expect(await detectGoalReachedOnSave(userId, wId)).toEqual([])
  })

  it('недобор веса → цель не достигнута', async () => {
    await writeGoals(userId, goal())
    const wId = await wk(userId, '2026-02-01', [{ weight: 95, reps: 5 }])
    expect(await detectGoalReachedOnSave(userId, wId)).toEqual([])
  })

  it('вес×повторы: нужный вес, но мало повторов — не достигнута', async () => {
    await writeGoals(userId, goal({ targetReps: 5 }))
    const wId = await wk(userId, '2026-02-01', [{ weight: 100, reps: 3 }])
    expect(await detectGoalReachedOnSave(userId, wId)).toEqual([])
  })

  it('вес×повторы: один подход с весом И повторами закрывает цель', async () => {
    await writeGoals(userId, goal({ targetReps: 5 }))
    await wk(userId, '2026-02-01', [{ weight: 100, reps: 3 }])
    const wId = await wk(userId, '2026-02-05', [{ weight: 100, reps: 5 }])
    const reached = await detectGoalReachedOnSave(userId, wId)
    expect(reached).toHaveLength(1)
    expect(reached[0]).toMatchObject({ metric: 'weight', value: 100, reps: 5 })
  })

  it('нет активных целей → ранний выход, пусто', async () => {
    const wId = await wk(userId, '2026-02-01', [{ weight: 100, reps: 5 }])
    expect(await detectGoalReachedOnSave(userId, wId)).toEqual([])
  })
})

describe('countUnread / markAllSeen / getSeenAt (водяной знак)', () => {
  it('ветка гасит только свои сообщения и реакции на комментарии, сохраняя историю', async () => {
    const at = '2026-10-01T10:00:00.123456Z'
    const other = { user_id: 'friend', created_at: at, body: 'текст' }
    const comments = [
      { ...other, id: 'c1', mentioned_me: true },
      { ...other, id: 'c2', reply_to_user: userId, mentioned_me: true },
      { ...other, id: 'own', user_id: userId, last_reaction_at: at },
    ]
    await db.feed.bulkPut([
      { id: 'w1', user_id: 'friend', comments },
      { id: 'w2', user_id: userId, comments: [{ ...other, id: 'c3' }], reactions: [{ ...other, kind: 'fire' }] },
    ])
    const key = 'cmt_react_' + userId
    const reaction = { type: 'comment_react', workoutId: 'w1', commentId: 'own', at }
    await setMeta(key, [reaction])
    expect(await countUnread(userId)).toBe(5)
    await markThreadSeen('another', 'w1', comments)
    expect(await countUnread(userId)).toBe(5)
    await markThreadSeen(userId, 'w1', comments)
    expect(await getSeenAt(userId)).toBe('')
    expect(await countUnread(userId)).toBe(2)
    const list = await getNotifications(userId)
    expect(list).toHaveLength(5)
    expect(list.filter(n => n.threadSeen).map(n => n.mode ?? n.type)).toEqual(['mention', 'reply', 'comment_react'])
    expect((await getUserMetaState()).thread_seen.dirty).toBe(1)
    expect(await readSyncedMeta(userId, 'thread_seen')).toHaveProperty('w1')
    await setMeta(key, [{ ...reaction, at: '2026-10-01T10:00:00.123457Z' }])
    expect(await countUnread(userId)).toBe(3)
    await markThreadSeen(userId, 'w2', [{ ...other, id: 'c3' }])
    expect(await countUnread(userId)).toBe(2)
    await markAllSeen(userId, await getNotifications(userId))
    expect(await countUnread(userId)).toBe(0)
  })

  it('достигнутая цель дает непрочитанное, markAllSeen обнуляет', async () => {
    // Готовая достигнутая цель → уведомление типа goal в списке.
    await writeGoals(userId, [{
      exerciseId: 'ex_bench', exerciseName: 'Жим', metric: 'weight',
      targetWeight: 100, achievedAt: '2026-03-01T10:00:00.000Z',
    }])
    expect(await getSeenAt(userId)).toBe('') // еще не открывали
    expect(await countUnread(userId)).toBeGreaterThanOrEqual(1)

    const list = await getNotifications(userId)
    expect(list.some((n) => n.type === 'goal')).toBe(true)
    await markAllSeen(userId, list)

    expect(await getSeenAt(userId)).toBeTruthy()
    expect(await countUnread(userId)).toBe(0)
  })

  it('метка «прочитано» не уходит в будущее из-за события с будущей датой', async () => {
    const future = new Date(Date.now() + 365 * 86400000).toISOString()
    await markAllSeen(userId, [{ id: 'x', type: 'pr', at: future }])
    const seen = await getSeenAt(userId)
    expect(seen < future).toBe(true)
    expect(new Date(seen).getTime()).toBeLessThanOrEqual(Date.now() + 1000)
  })

  it('getNotifications сортирует свежие сверху', async () => {
    await writeGoals(userId, [
      { exerciseId: 'ex_a', exerciseName: 'A', metric: 'weight', targetWeight: 50, achievedAt: '2026-01-01T00:00:00.000Z' },
      { exerciseId: 'ex_b', exerciseName: 'B', metric: 'weight', targetWeight: 60, achievedAt: '2026-05-01T00:00:00.000Z' },
    ])
    const list = await getNotifications(userId)
    const goals = list.filter((n) => n.type === 'goal')
    expect(goals).toHaveLength(2)
    // свежая (май) должна идти раньше старой (январь)
    expect(goals[0].at > goals[1].at).toBe(true)
  })
})

// Режим админа «Видеть всех» (27.10.2026): тех, кого видно только из-за режима, в уведомлениях нет.
describe('getNotifications и режим «Видеть всех»', () => {
  const item = (id, user_id, at, weight) => ({
    id, user_id, user_name: user_id, performed_at: at, created_at: at,
    entries: [{ exercise_id: 'ex_bench', exercise: bench, sets: [{ weight, reps: 1 }] }],
  })
  it('«побил твой рекорд» — от друга есть, от «чужого» нет', async () => {
    await loginDb.users.bulkPut([userId, 'friend', 'stranger'].map((id) => ({ id, sex: 'm' })))
    await wk(userId, '2026-01-01T10:00:00.000Z', [{ weight: 80, reps: 1 }])
    await db.feed.bulkPut([
      item('f0', 'friend', '2026-01-02T10:00:00.000Z', 70), item('f1', 'friend', '2026-01-03T10:00:00.000Z', 90),
      item('s0', 'stranger', '2026-01-02T10:00:00.000Z', 70), item('s1', 'stranger', '2026-01-03T10:00:00.000Z', 95),
    ])
    const who = async () => (await getNotifications(userId)).filter((n) => n.type === 'beaten').map((n) => n.who).sort()
    expect(await who()).toEqual(['friend', 'stranger'])
    await setMeta(VIEW_ALL_KEY, { until: '2099-01-01T00:00:00Z', extra: ['stranger'] })
    expect(await who()).toEqual(['friend'])
  })

  it.each([
    ['f', 'm', 0], ['m', 'f', 0], ['f', 'f', 1], ['m', 'm', 1],
    [null, 'm', 0], ['f', null, 0], [null, null, 0],
  ])('пол %s и %s: число сравнений %s', async (mine, theirs, count) => {
    const friend = `${userId}-friend`
    await loginDb.users.bulkPut([{ id: userId, sex: mine }, { id: friend, sex: theirs }])
    await wk(userId, '2026-01-01', [{ weight: 80, reps: 1 }])
    await db.feed.bulkPut([
      item('f0', friend, '2026-01-02', 70), item('f1', friend, '2026-01-03', 90),
    ])
    expect((await getNotifications(userId)).filter((n) => n.type === 'beaten')).toHaveLength(count)
    // Смена пола в профиле убирает старое сравнение без перезагрузки ленты.
    await loginDb.users.put({ id: friend, sex: null })
    expect((await getNotifications(userId)).filter((n) => n.type === 'beaten')).toEqual([])
  })
})
