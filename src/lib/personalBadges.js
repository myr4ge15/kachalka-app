import { localYmd, weekIndexOf } from './calendar.js'
import { daysBetween } from './body.js'
import { currentExerciseShapes, entryExId, entryUnitMetric, mainEntries, workoutChronology } from './entries.js'
import { leadingValue } from './metric.js'
import { loadUnit, loadValue } from './setLoad.js'

export const PERSONAL_BADGES = [
  { id: 'encore', icon: '🎯', name: 'На бис', desc: 'В другой день повторить свой рекордный подход.' },
  { id: 'plus_one', icon: '🧱', name: 'Плюс один', desc: 'В знакомом весовом упражнении сделать на один повтор больше своего лучшего результата с этим весом.' },
  { id: 'unassisted', icon: '🔓', name: 'Без подмоги', desc: 'Впервые выполнить подход со своим весом в упражнении, которое раньше делал с противовесом.' },
  { id: 'comeback', icon: '🔄', name: 'С возвращением', desc: 'После перерыва от трёх недель провести две тренировки в разные дни за семь дней.' },
  { id: 'signature_weeks', icon: '🎵', name: 'Коронный номер', desc: 'Выполнять одно и то же упражнение в шесть разных недель.', threshold: 6 },
].map(def => ({ threshold: 1, cat: 'personal', valueKey: def.id, ...def }))

// День выпуска v2.1.0. Старые подходы дают базу для сравнения, но не награду.
const START_DAY = '2026-11-30'

// v2.1.0 сохраняла и дорелизные награды. Проверяем обе копии при слиянии,
// иначе старая дата победит заново заработанную на другом устройстве.
export function eligibleBadgeMap(raw) {
  if (!raw || typeof raw !== 'object') return {}
  const map = { ...raw }
  // Старый «Коронный номер» считал недели до выпуска даже при поздней выдаче.
  delete map.signature
  for (const def of PERSONAL_BADGES) {
    const rec = map[def.id]
    if (!rec) continue
    const day = rec.at && localYmd(rec.at)
    if (!day || day < START_DAY) delete map[def.id]
  }
  return map
}

// Один результат за тренировку и вес, даже если упражнение записано несколькими строками.
function workoutExercises(workout, shapes) {
  const groups = new Map()
  for (const entry of mainEntries(workout)) {
    const id = entryExId(entry)
    const sets = entry.sets?.filter(s => Number(s?.reps) > 0 || Number(s?.weight) > 0)
    if (!id || !sets?.length) continue
    const shape = shapes.get(id)
    const metric = entryUnitMetric(entry, shape?.metric)
    const key = id + ':' + metric
    if (!groups.has(key)) groups.set(key, { key, id, metric, name: shape?.name ?? entry.exercise?.name ?? entry.name, sets: [] })
    groups.get(key).sets.push(...sets)
  }
  return groups.values()
}

function evaluateSets(group, history, day, award) {
  const { metric, sets } = group
  const comparable = sets.filter(s => loadUnit(s) !== 'block')
  const best = leadingValue(metric, comparable)
  const signature = s => [Number(s.weight) || 0, Number(s.reps) || 0].join(':')
  if (history.recordDay && history.recordDay !== day &&
      comparable.some(s => history.recordSets.has(signature(s)))) award('encore')
  if (best > history.best) {
    if (history.best > 0) {
      history.recordDay = day
      history.recordSets = new Set(comparable.filter(s => leadingValue(metric, [s]) === best).map(signature))
    }
    history.best = best
  }
  if (metric === 'weight') {
    const session = new Map()
    for (const set of sets) {
      const block = loadUnit(set) === 'block'
      const weight = Number(block ? loadValue(set) : set.weight)
      const load = block ? 'block:' + weight : weight
      const reps = Number(set.reps)
      if (!(weight > 0 && reps > 0)) continue
      const previous = history.byLoad.get(load)
      if (previous != null && reps === previous + 1) award('plus_one')
      session.set(load, Math.max(reps, session.get(load) ?? 0))
    }
    for (const [load, reps] of session) history.byLoad.set(load, Math.max(reps, history.byLoad.get(load) ?? 0))
  }
  if (metric === 'reps') {
    for (const s of sets) {
      if (Number(s.weight) < 0) history.assisted = true
      else if (Number(s.weight ?? 0) === 0) {
        if (history.assisted && !history.unassisted) award('unassisted')
        history.unassisted = true
      }
    }
  }
}

export function personalBadgeHistory(workouts = []) {
  const earned = {}
  const weeks = new Map()
  const histories = new Map()
  const shapes = currentExerciseShapes(workouts)
  let leader = null
  let previousDay = null
  let returnDay = null
  for (const w of [...workouts].filter(w => w.performed_at && !w._deleted).sort(workoutChronology)) {
    const day = localYmd(w.performed_at)
    if (!day) continue
    const eligible = day >= START_DAY
    const award = (id, name) => {
      if (eligible) earned[id] ??= { at: w.performed_at, workoutId: w.id, name }
    }
    if (previousDay && previousDay !== day) {
      if (daysBetween(previousDay, day) >= 21) returnDay = day
      else if (returnDay) {
        if (daysBetween(returnDay, day) < 7) award('comeback')
        returnDay = null
      }
    }
    previousDay = day
    for (const group of workoutExercises(w, shapes)) {
      const { id, name, key } = group
      if (!weeks.has(id)) weeks.set(id, new Set())
      const seen = weeks.get(id)
      const week = weekIndexOf(w.performed_at)
      if (eligible && !seen.has(week)) {
        seen.add(week)
        if (seen.size >= (leader?.count ?? 0)) leader = { count: seen.size, name, workoutId: w.id }
        if (seen.size === 6) award('signature_weeks', name)
      }
      if (!histories.has(key)) histories.set(key, { best: 0, byLoad: new Map() })
      evaluateSets(group, histories.get(key), day, badge => award(badge, name))
    }
  }
  return { earned, leader }
}
