// ============================================================================
// Достижения / бейджи (🎮 система мотивации) — чистые функции БЕЗ Dexie/сети.
//
// Вехи (пороги) по четырем категориям, посчитанные из уже имеющихся данных
// профиля. Даты получения хранит слой БД (db/badges.js) в персональной `meta`;
// здесь — только «какие вехи закрыты сейчас» и прогресс до следующей. Никакого
// IndexedDB → все тестируется в node.
//
// Опираемся на готовые агрегаты (формулы не дублируем):
//   profileStats.currentStreak / totalTonnage / fmtTonnage, records.minePrs.
// Серии засчитываем по МАКСИМАЛЬНОЙ за историю (прерванная серия не закрывает
// высокие вехи навсегда) — для этого локальный maxStreakWeeks.
// ============================================================================
import { weekIndexOf } from './calendar.js'
import { mainEntries, workoutChronology } from './entries.js'
import { currentStreak, totalTonnage, fmtTonnage } from './profileStats.js'
import { minePrs } from './records.js'
import { cmpIsoAsc } from './cmp.js'
import { normMetric, setTonnage } from './metric.js'
import { personalBadgeHistory, PERSONAL_BADGES } from './personalBadges.js'

// Максимальная серия недель подряд за всю историю (число КАЛЕНДАРНЫХ недель с
// хотя бы одной тренировкой, идущих без пропуска). Пусто → 0.
export function maxStreakWeeks(workouts) {
  const weeks = new Set()
  for (const w of workouts ?? []) {
    if (!w.performed_at) continue
    weeks.add(weekIndexOf(w.performed_at))
  }
  if (weeks.size === 0) return 0
  const sorted = [...weeks].sort((a, b) => a - b)
  let best = 1
  let run = 1
  for (let i = 1; i < sorted.length; i++) {
    run = sorted[i] === sorted[i - 1] + 1 ? run + 1 : 1
    if (run > best) best = run
  }
  return best
}

// Определения вех — единый источник правды для экрана и детекта. `valueKey` —
// какое поле из currentValues сравнивать с `threshold`. Для объема threshold в
// КГ (сравнивается с тоннажем в кг), в UI показывается тоннами через fmtTonnage.
export const BADGES = [
  ...PERSONAL_BADGES,
  // Регулярность (число тренировок)
  { id: 'reg_1', cat: 'regularity', valueKey: 'count', threshold: 1, icon: '🌱', name: 'Первый шаг', desc: 'Первая тренировка в журнале' },
  { id: 'reg_10', cat: 'regularity', valueKey: 'count', threshold: 10, icon: '💪', name: '10 тренировок', desc: 'Десять тренировок позади' },
  { id: 'reg_50', cat: 'regularity', valueKey: 'count', threshold: 50, icon: '🏋️', name: '50 тренировок', desc: 'Полсотни тренировок — втянулся' },
  { id: 'reg_100', cat: 'regularity', valueKey: 'count', threshold: 100, icon: '🎖️', name: 'Железная сотня', desc: 'Сто тренировок за плечами' },
  // Серии недель подряд (по макс. за историю)
  { id: 'streak_3', cat: 'streak', valueKey: 'maxStreakWeeks', threshold: 3, icon: '🔥', name: '3 недели подряд', desc: 'Три недели без пропусков' },
  { id: 'streak_7', cat: 'streak', valueKey: 'maxStreakWeeks', threshold: 7, icon: '⚡', name: 'Постоянный', desc: 'Семь недель подряд — режим' },
  { id: 'streak_30', cat: 'streak', valueKey: 'maxStreakWeeks', threshold: 30, icon: '🌟', name: 'Несокрушимый', desc: 'Тридцать недель без срывов' },
  // Объем (суммарный тоннаж, порог в кг)
  { id: 'vol_10', cat: 'volume', valueKey: 'tonnage', threshold: 10_000, icon: '🪨', name: '10 тонн', desc: 'Суммарно поднято 10 тонн' },
  { id: 'vol_100', cat: 'volume', valueKey: 'tonnage', threshold: 100_000, icon: '🏗️', name: '100 тонн', desc: 'Суммарно поднято 100 тонн' },
  { id: 'vol_1000', cat: 'volume', valueKey: 'tonnage', threshold: 1_000_000, icon: '🦍', name: 'Король объема', desc: 'Суммарно поднята тысяча тонн' },
  // Рекорды (число личных рекордов)
  { id: 'pr_1', cat: 'records', valueKey: 'prCount', threshold: 1, icon: '🥉', name: 'Первый рекорд', desc: 'Побит первый личный рекорд' },
  { id: 'pr_10', cat: 'records', valueKey: 'prCount', threshold: 10, icon: '🥈', name: '10 рекордов', desc: 'Десять личных рекордов' },
  { id: 'pr_50', cat: 'records', valueKey: 'prCount', threshold: 50, icon: '🤖', name: 'Терминатор', desc: 'Полсотни личных рекордов' },
]

// Порядок категорий для экрана + подписи.
export const BADGE_CATS = [
  { cat: 'personal', label: 'Личные достижения', icon: '🏅' },
  { cat: 'regularity', label: 'Регулярность', icon: '⚡' },
  { cat: 'streak', label: 'Серии подряд', icon: '🔥' },
  { cat: 'volume', label: 'Объем', icon: '🦍' },
  { cat: 'records', label: 'Рекорды', icon: '🏆' },
]

// Один проход по истории → значения всех метрик, на которых стоят вехи.
// Переиспользуем готовые функции, серию берем максимальную за историю.
export function currentValues(workouts, now = new Date(), personal = personalBadgeHistory(workouts ?? [])) {
  const list = workouts ?? []
  return {
    ...Object.fromEntries(Object.keys(personal.earned).map(id => [id, 1])),
    signature_weeks: personal.leader?.count ?? 0,
    count: list.length,
    streakWeeks: currentStreak(list, now), // текущая — для справки/подписи
    maxStreakWeeks: maxStreakWeeks(list), // драйвер бейджей серий
    tonnage: totalTonnage(list),
    prCount: minePrs(list).length,
  }
}

// Прогресс до конкретной вехи. { done, value, target, pct }.
export function badgeProgress(def, values) {
  const value = Number(values?.[def.valueKey]) || 0
  const target = Number(def.threshold) || 0
  const done = target > 0 && value >= target
  const pct = target > 0 ? Math.min(100, Math.round((value / target) * 100)) : 0
  return { done, value, target, pct }
}

// Оценка всех вех против текущих значений и уже выданных дат.
//   earned      — id вех, считающихся полученными (закрыты СЕЙЧАС ИЛИ уже
//                 отмечены в earnedMap — необратимость: упавший показатель бейдж
//                 не снимает);
//   newlyEarned — закрыты сейчас, но еще НЕ отмечены (кандидаты на выдачу/тост).
export function evaluateBadges(values, earnedMap, now = new Date()) {
  void now
  const earned = []
  const newlyEarned = []
  const map = earnedMap ?? {}
  for (const def of BADGES) {
    const already = !!map[def.id]
    const { done } = badgeProgress(def, values)
    if (done || already) earned.push(def.id)
    if (done && !already) newlyEarned.push(def.id)
  }
  return { earned, newlyEarned }
}

// Ближайшая незакрытая веха (по проценту готовности) — для шапки экрана
// «до <бейдж> — еще N». null, если все получено.
export function nextBadge(values, earnedMap = {}) {
  let best = null
  for (const def of BADGES) {
    if (earnedMap[def.id] || (def.cat === 'personal' && !values[def.valueKey])) continue
    const p = badgeProgress(def, values)
    if (p.done) continue
    if (!best || p.pct > best.pct) {
      best = { def, value: p.value, target: p.target, pct: p.pct, remaining: p.target - p.value }
    }
  }
  return best
}

// Форматирование значения/порога в единицах категории (объем → тонны через
// fmtTonnage, остальное — целое число). Возвращает строку для подписи.
export function fmtBadgeValue(def, value) {
  if (def?.cat === 'volume') {
    const t = fmtTonnage(Number(value) || 0)
    return `${t.value} ${t.unit}`
  }
  return String(Math.round(Number(value) || 0))
}

// ИСТОРИЧЕСКАЯ дата получения каждого сейчас-закрытого бейджа (Slice 2): проход
// по хронологии вместо «сегодня» у бэкфилла. Возвращает { [badgeId]: ISO }.
// Регулярность — дата N-й тренировки; объем — момент, когда накопленный тоннаж
// пересек порог; рекорды — дата N-го личного рекорда (minePrs хронологичен);
// серии — дата тренировки, завершившей серию нужной длины (первая тренировка
// завершающей недели). Для незакрытых вех записи нет.
export function badgeEarnedDates(workouts, personal = personalBadgeHistory(workouts ?? [])) {
  const out = Object.fromEntries(Object.entries(personal.earned).map(([id, rec]) => [id, rec.at]))
  const chron = [...(workouts ?? [])]
    .filter((w) => w.performed_at)
    .sort((a, b) => cmpIsoAsc(a.performed_at, b.performed_at) || cmpIsoAsc(a.created_at, b.created_at))

  // Регулярность: дата N-й по счету тренировки.
  for (const def of BADGES) {
    if (def.cat === 'regularity' && chron.length >= def.threshold) {
      out[def.id] = chron[def.threshold - 1].performed_at
    }
  }

  // Объем: накапливаем тоннаж, ловим момент пересечения каждого порога.
  const volDefs = BADGES.filter((b) => b.cat === 'volume').sort((a, b) => a.threshold - b.threshold)
  const volPending = new Set(volDefs.map((d) => d.id))
  let cum = 0
  for (const w of chron) {
    for (const e of mainEntries(w)) {
      for (const s of e.sets ?? []) {
        cum += setTonnage(normMetric(e.metric ?? e.exercise?.metric), s) // км дистанции — не кг
      }
    }
    for (const def of volDefs) {
      if (volPending.has(def.id) && cum >= def.threshold) {
        out[def.id] = w.performed_at
        volPending.delete(def.id)
      }
    }
  }

  // Рекорды: дата N-го личного рекорда (minePrs уже в хронологии, поле .at).
  const prs = minePrs(workouts)
  for (const def of BADGES) {
    if (def.cat === 'records' && prs.length >= def.threshold) {
      out[def.id] = prs[def.threshold - 1].at
    }
  }

  // Серии: неделя → самая ранняя тренировка в ней; идем по неделям, растим серию,
  // при достижении нужной длины ставим дату завершившей неделю тренировки.
  const weekFirst = new Map()
  for (const w of chron) {
    const wi = weekIndexOf(w.performed_at)
    if (!weekFirst.has(wi)) weekFirst.set(wi, w.performed_at) // chron asc → первая = ранняя
  }
  const weeksSorted = [...weekFirst.keys()].sort((a, b) => a - b)
  const streakDefs = BADGES.filter((b) => b.cat === 'streak').sort((a, b) => a.threshold - b.threshold)
  const streakPending = new Set(streakDefs.map((d) => d.id))
  let run = 0
  for (let i = 0; i < weeksSorted.length; i++) {
    run = i > 0 && weeksSorted[i] === weeksSorted[i - 1] + 1 ? run + 1 : 1
    for (const def of streakDefs) {
      if (streakPending.has(def.id) && run >= def.threshold) {
        out[def.id] = weekFirst.get(weeksSorted[i])
        streakPending.delete(def.id)
      }
    }
  }

  return out
}

// На Главной нужен достижимый следующий шаг. Для серии важна текущая цепочка,
// а исторический максимум исключает уже заработанные награды до разметки meta.
export function homeBadgeHint(workouts, earnedMap = {}, now = new Date()) {
  if (!workouts.length) return null
  const latest = workouts.reduce((a, b) => workoutChronology(a, b) > 0 ? a : b)
  const personal = personalBadgeHistory(workouts)
  const week = weekIndexOf(latest.performed_at)
  const firstOfWeek = !workouts.some(w => w !== latest && weekIndexOf(w.performed_at) === week)
  const streak = currentStreak(workouts, now)
  const maxStreak = maxStreakWeeks(workouts)
  const options = []
  for (const def of BADGES) {
    if (earnedMap[def.id]) continue
    let value, step, advanced
    if (def.cat === 'regularity') {
      value = workouts.length
      step = 'Запиши ещё одну тренировку'
      advanced = true
    } else if (def.cat === 'streak' && maxStreak < def.threshold) {
      value = streak
      step = week === weekIndexOf(now) ? 'Запиши тренировку на следующей неделе' : 'Запиши тренировку на этой неделе'
      advanced = firstOfWeek
    } else if (def.id === 'signature_weeks') {
      value = personal.leader?.count
      step = 'Повтори упражнение ещё в одну неделю'
      advanced = personal.leader?.workoutId === latest.id
    } else continue
    if (value > 0 && value === def.threshold - 1) {
      options.push({ id: def.id, name: def.name, step, advanced, pct: value / def.threshold })
    }
  }
  options.sort((a, b) => Number(b.advanced) - Number(a.advanced) || b.pct - a.pct)
  return options[0] ?? null
}
