// Интеграционные тесты db-обвязки достижений (db/badges.js) на реальном Dexie
// поверх fake-indexeddb. Чистый движок (lib/badges.js) покрыт отдельно — здесь
// проверяем ОРКЕСТРАЦИЮ: сбор данных экрана из истории, тихий бэкфилл вех задним
// числом и ключевое поведение детекта — ПЕРВЫЙ проход не спамит тостами (тихо
// размечает историю), последующее живое получение возвращает бейдж для тоста.
import 'fake-indexeddb/auto' // ПЕРВЫМ: ставит глобальный indexedDB до Dexie-модулей
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { openUserDb, closeUserDb } from './local.js'
import { uniqueUserId } from '../test/idbHarness.js'
import { saveWorkout, getBadges } from './repo.js'
import { getBadgesView, backfillBadges, detectBadgesOnSave } from './badges.js'
import { updateSyncedMeta, getUserMetaState } from './userMeta.js'
import { BADGES } from '../lib/badges.js'

const bench = { id: 'ex_bench', name: 'Жим лежа', muscle_group: 'грудь', is_bench_lift: true, metric: 'weight' }
// Одинаковые тренировки: рекордов нет (minePrs требует prev>0), тоннаж мал —
// в игру входят только вехи регулярности (число тренировок), что и нужно.
const wk = (userId, at = '2026-02-01') =>
  saveWorkout({ user_id: userId, performed_at: at, entries: [{ exercise: bench, sets: [{ weight: 100, reps: 5 }] }] })

let userId
beforeEach(async () => {
  userId = uniqueUserId()
  await openUserDb(userId)
})
afterEach(async () => {
  await closeUserDb()
})

describe('getBadgesView', () => {
  it('пустая история → ничего не получено, структура валидна', async () => {
    const view = await getBadgesView(userId)
    expect(view.total).toBe(BADGES.length)
    expect(view.earnedCount).toBe(0)
    expect(view.cats).toHaveLength(5)
    expect(view.values.count).toBe(0)
    expect(view.next).toBeTruthy() // ближайшая незакрытая веха есть
  })

  it('первая тренировка закрывает веху reg_1', async () => {
    await wk(userId)
    const view = await getBadgesView(userId)
    expect(view.values.count).toBe(1)
    expect(view.earnedCount).toBeGreaterThanOrEqual(1)
    const reg = view.cats.find((c) => c.cat === 'regularity')
    const first = reg.badges.find((b) => b.def.id === 'reg_1')
    expect(first.done).toBe(true)
  })
})

describe('backfillBadges', () => {
  it('тихо штампует закрытые вехи как backfilled и идемпотентен', async () => {
    await wk(userId)
    await backfillBadges(userId)
    const map1 = await getBadges(userId)
    expect(map1.reg_1).toMatchObject({ backfilled: true })
    expect(map1.reg_1.at).toBeTruthy()
    // повторный вызов ничего не ломает и не переразмечает
    await backfillBadges(userId)
    const map2 = await getBadges(userId)
    expect(map2.reg_1.at).toBe(map1.reg_1.at)
  })
})

describe('detectBadgesOnSave', () => {
  it('старая личная награда скрыта и зарабатывается новой тренировкой', async () => {
    await wk(userId, '2026-02-01')
    await saveWorkout({ user_id: userId, performed_at: '2026-02-02', entries: [
      { exercise: bench, sets: [{ weight: 100, reps: 6 }] },
    ] })
    await updateSyncedMeta(userId, 'badges', () => ({ reg_1: { at: '2026-02-01' }, plus_one: { at: '2026-02-02', backfilled: true } }))
    await wk(userId, '2026-02-03')
    const fresh = await detectBadgesOnSave(userId, 'latest')
    expect(fresh.some(def => def.id === 'plus_one')).toBe(false)
    expect((await getBadgesView(userId)).cats.find(c => c.cat === 'personal').earnedCount).toBe(0)
    await backfillBadges(userId)
    expect((await getBadges(userId)).plus_one).toBeUndefined()
    const id = await saveWorkout({ user_id: userId, performed_at: '2026-12-01', entries: [
      { exercise: bench, sets: [{ weight: 100, reps: 7 }] },
    ] })
    expect((await detectBadgesOnSave(userId, id)).map(def => def.id)).toContain('plus_one')
    expect((await getBadges(userId)).plus_one).toMatchObject({ backfilled: false, name: bench.name })
  })
  it('первый проход (пустая meta) — бэкфилл без тоста: пусто, но дата проставлена', async () => {
    await wk(userId)
    const toasts = await detectBadgesOnSave(userId)
    expect(toasts).toEqual([]) // тостов на первом проходе нет
    const map = await getBadges(userId)
    expect(map.reg_1).toMatchObject({ backfilled: true })
  })

  it('живое получение после первого прохода возвращает бейдж для тоста', async () => {
    // 1) первый проход: одна тренировка → reg_1 размечен тихо
    await wk(userId)
    await detectBadgesOnSave(userId)
    // 2) добираем до 10 тренировок → reg_10 закрывается уже «вживую»
    for (let i = 0; i < 9; i++) await wk(userId)
    const toasts = await detectBadgesOnSave(userId)
    expect(toasts.map((d) => d.id)).toContain('reg_10')
    const map = await getBadges(userId)
    expect(map.reg_10.backfilled).toBe(false) // живое получение, не бэкфилл
  })
})

// РЕВЬЮ-КОДА-2026-10-02, мелочи: карта бейджей читалась до долгого getWorkouts и
// писалась после — бейдж, принятый за это время (pull с другого устройства),
// молча перетирался.
describe('бейджи: запись не теряет параллельную правку', () => {
  it('backfill и параллельно пришедший бейдж — оба в карте', async () => {
    await wk(userId)
    const remote = { at: '2026-01-01T00:00:00.000Z', backfilled: false }
    await Promise.all([
      backfillBadges(userId),
      updateSyncedMeta(userId, 'badges', (cur) => ({ ...(cur ?? {}), remote_badge: remote })),
    ])
    const map = await getBadges(userId)
    expect(map.remote_badge).toEqual(remote)
    expect(map.reg_1).toMatchObject({ backfilled: true })
  })

  it('detectBadgesOnSave без новых вех не пишет и не ставит dirty', async () => {
    expect(await detectBadgesOnSave(userId)).toEqual([])
    expect((await getUserMetaState()).badges.dirty).toBe(0)
  })
})
