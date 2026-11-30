// ============================================================================
// Достижения / бейджи — слой БД (PLAN-badges, Slice 1b). Читает уже локальные
// данные (свои тренировки) и кормит их чистому движку src/lib/badges.js; даты
// получения хранит в персональной meta (repo.getBadges/writeBadges). Схему/синк
// не трогаем — все из денормализованных entries, офлайн-доступно.
//
// Необратимость (PLAN §2.1): выданный бейдж не снимается, даже если показатель
// позже упал — поэтому дату штампуем один раз и дальше опираемся на нее.
// Бэкфилл (PLAN §2.2): исторические вехи размечаются задним числом ТИХО
// (backfilled:true) — без тоста и без записи на «Колокольчик». Тост/колокольчик —
// только за живое получение на сохранении тренировки.
// ============================================================================
import { getWorkouts, getBadges } from './repo.js'
import { updateSyncedMeta } from './userMeta.js'
import { nowIso } from './local.js'
import { personalBadgeHistory } from '../lib/personalBadges.js'
import {
  BADGES,
  BADGE_CATS,
  currentValues,
  badgeProgress,
  evaluateBadges,
  nextBadge,
  badgeEarnedDates,
} from '../lib/badges.js'

const BADGE_BY_ID = Object.fromEntries(BADGES.map((b) => [b.id, b]))

// Данные экрана «Достижения»: категории с плитками (получен + дата ИЛИ прогресс),
// сводка (получено X из Y) и ближайшая незакрытая веха. Только чтение.
export async function getBadgesView(userId) {
  const [workouts, earnedMap] = await Promise.all([getWorkouts(userId), getBadges(userId)])
  const personal = personalBadgeHistory(workouts)
  const values = currentValues(workouts, undefined, personal)
  const cats = BADGE_CATS.map((c) => {
    const defs = BADGES.filter((b) => b.cat === c.cat)
    const badges = defs.map((def) => {
      const progress = badgeProgress(def, values)
      const rec = earnedMap[def.id]
      // Получен = закрыт сейчас ИЛИ уже отмечен в meta (необратимость).
      const done = progress.done || !!rec
      const exerciseName = rec?.name ?? personal.earned[def.id]?.name ??
        (def.id === 'signature' ? personal.leader?.name : null)
      return { def, done, at: rec?.at ?? null, backfilled: !!rec?.backfilled, progress, exerciseName }
    })
    return {
      cat: c.cat,
      label: c.label,
      icon: c.icon,
      badges,
      earnedCount: badges.filter((b) => b.done).length,
      total: defs.length,
      // Подпись «макс. серия за историю» у секции серий (Slice 2) — та самая
      // величина, что засчитывает вехи серий.
      note: c.cat === 'streak' && values.maxStreakWeeks > 0
        ? `макс. серия: ${values.maxStreakWeeks} нед.`
        : null,
    }
  })
  const { earned } = evaluateBadges(values, earnedMap)
  return {
    cats,
    total: BADGES.length,
    earnedCount: earned.length,
    next: nextBadge(values, earnedMap),
    values,
  }
}

// Тихая разметка исторических вех (первый заход на экран). Проставляет дату всем
// закрытым, но еще не отмеченным бейджам как backfilled — чтобы у полученных была
// дата и держалась необратимость. Идемпотентно; не создает тостов/уведомлений.
//
// Карту бейджей читаем и пишем ОДНОЙ транзакцией (updateSyncedMeta): раньше между
// getBadges и writeBadges мог вклиниться pullUserMeta (бейджи с другого
// устройства) или параллельный detectBadgesOnSave — и их запись молча
// перетиралась картой, собранной из старого (РЕВЬЮ-КОДА-2026-10-02, мелочи).
export async function backfillBadges(userId) {
  const workouts = await getWorkouts(userId)
  const personal = personalBadgeHistory(workouts)
  const values = currentValues(workouts, undefined, personal)
  const dates = badgeEarnedDates(workouts, personal)
  const now = nowIso()
  await updateSyncedMeta(userId, 'badges', (cur) => {
    const earnedMap = asBadgeMap(cur)
    const next = { ...earnedMap }
    let changed = false
    for (const def of BADGES) {
      if (!next[def.id] && badgeProgress(def, values).done) {
        next[def.id] = { at: dates[def.id] ?? now, backfilled: true, name: personal.earned[def.id]?.name }
        changed = true
      }
    }
    return changed ? next : cur // без изменений — не пишем и не ставим dirty
  })
}

// Сырое значение badges_ из meta → карта (как repo.getBadges).
function asBadgeMap(v) {
  return v && typeof v === 'object' ? v : {}
}

// Новые бейджи, закрытые ИМЕННО этим сохранением (для тоста после тренировки).
// Штампует их даты в meta и возвращает определения для показа. ПЕРВЫЙ проход
// (meta еще пуста — фича только включилась у пользователя с историей) считаем
// бэкфиллом: даты проставляем, но тост НЕ показываем и на «Колокольчик» не шлем
// (не спамим десятком исторических вех). Дальше — уже живое получение с тостом.
export async function detectBadgesOnSave(userId, workoutId) {
  const workouts = await getWorkouts(userId)
  const personal = personalBadgeHistory(workouts)
  const values = currentValues(workouts, undefined, personal)
  const now = nowIso()
  // Решение (что нового, первый ли проход) принимаем по карте, прочитанной ВНУТРИ
  // транзакции записи — см. комментарий у backfillBadges.
  let newlyEarned = []
  let firstPass = false
  await updateSyncedMeta(userId, 'badges', (cur) => {
    const earnedMap = asBadgeMap(cur)
    firstPass = Object.keys(earnedMap).length === 0
    newlyEarned = evaluateBadges(values, earnedMap).newlyEarned
    if (!newlyEarned.length) return cur
    // Первый проход (бэкфилл истории) — исторические даты; живое получение — сейчас.
    const dates = firstPass ? badgeEarnedDates(workouts, personal) : null
    const next = { ...earnedMap }
    for (const id of newlyEarned) {
      const result = personal.earned[id]
      const backfilled = firstPass || Boolean(result && workoutId && result.workoutId !== workoutId)
      next[id] = { at: result?.at ?? dates?.[id] ?? now, backfilled, name: result?.name }
    }
    newlyEarned = newlyEarned.filter(id => !next[id].backfilled)
    return next
  })
  if (!newlyEarned.length || firstPass) return []
  return newlyEarned.map((id) => BADGE_BY_ID[id]).filter(Boolean)
}
