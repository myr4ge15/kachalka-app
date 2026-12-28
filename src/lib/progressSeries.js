// ============================================================================
// Чистая логика экрана «Прогресс» — без React/Dexie/DOM, тестируется в node.
//
// Раньше жила инлайн в ProgressScreen.jsx (нарушение архитектурного правила «нетри-
// виальная бизнес-логика — в src/lib/ под Vitest», РЕВЬЮ-КОДА-2026-07-13). Здесь:
//   - collectExercises — список упражнений из истории (для пикера), жим сверху;
//   - buildSeries — ряд «по дням» для выбранного упражнения: ведущее значение за
//     день (лучший единичный подход), детект бегущего рекорда (isPr), направление
//     up/down/flat к прошлой сессии и расчетный 1ПМ (Эпли, только для весовых).
// ============================================================================
import { setTonnage } from './metric.js'
import { bestSetResult, compareResults } from './records.js'
import { bestOneRepMax } from './oneRepMax.js'
import { cmpIsoAsc } from './cmp.js'
import { localYmd } from './calendar.js'
import { currentExerciseShapes, isCurrentUnit, mainEntries } from './entries.js'

// Собрать упражнения, встречавшиеся в истории (только с непустыми подходами).
// Возвращает отсортированный массив { id, name, is_bench_lift, hasWeight, metric }:
// жим лежа — первым, дальше по имени (ru). hasWeight — фолбэк для легаси-записей
// без явного metric (есть ли хоть один подход с весом > 0).
// Имя, тип и флаг жима — из САМОГО СВЕЖЕГО снимка упражнения: старые тренировки
// хранят снимок на момент сохранения и после переименования/смены типа не
// обновляются; раньше побеждал порядок обхода, и в пикере оставалось старое имя
// (РЕВЬЮ-КОДА-2026-10-02, п. 17). hasWeight считаем только по записям в текущей
// единице — старые подходы с весом не должны делать reps-упражнение «весовым».
export function collectExercises(workouts) {
  const shapes = currentExerciseShapes(workouts)
  const map = new Map()
  for (const w of workouts ?? []) {
    for (const e of mainEntries(w)) {
      const id = e.exercise?.id ?? e.exercise_id
      if (!id) continue
      const sets = e.sets ?? []
      if (sets.length === 0) continue
      const shape = shapes.get(id)
      const rec = map.get(id) ?? {
        id,
        name: shape?.name ?? e.exercise?.name ?? 'Упражнение',
        is_bench_lift: Boolean(shape?.is_bench_lift),
        hasWeight: false,
        // явный тип упражнения по свежему снимку; у легаси-снимка — undefined,
        // экран решит по hasWeight
        metric: shape && !shape.legacy ? shape.metric : undefined,
      }
      if (!shape) {
        // Запись вне карты форм (напр. удаленная тренировка) — старое поведение.
        if (e.exercise?.name) rec.name = e.exercise.name
        if (e.exercise?.is_bench_lift) rec.is_bench_lift = true
        if (e.exercise?.metric) rec.metric = e.exercise.metric
      }
      if (isCurrentUnit(e, shape) && sets.some((s) => Number(s.weight) > 0)) rec.hasWeight = true
      map.set(id, rec)
    }
  }
  return Array.from(map.values()).sort(
    (a, b) =>
      Number(b.is_bench_lift) - Number(a.is_bench_lift) ||
      String(a.name).localeCompare(String(b.name), 'ru')
  )
}

// Построить ряд «по дням» для упражнения exerciseId. weighted — считать ли ведущим
// показателем вес (true) или повторы/секунды (false). Каждая точка:
//   { day, sets, value, orm, isPr, dir }.
// В ряд идут только записи в ТЕКУЩЕЙ единице упражнения (по свежему снимку):
// подходы, сделанные до смены типа, в другой единице и на одном графике с новыми
// несравнимы (РЕВЬЮ-КОДА-2026-10-02, п. 17).
// distance (v6.12.0) — ведущее число в weight (км), но 1ПМ не считаем.
export function buildSeries(workouts, exerciseId, weighted, { distance = false } = {}) {
  const shape = currentExerciseShapes(workouts).get(exerciseId)
  const byDay = new Map()
  for (const w of workouts ?? []) {
    // ЛОКАЛЬНЫЙ день, как в календаре, истории и Ритме. Срез ISO-строки давал день
    // по UTC: тренировка в 00:30 по Москве уезжала во «вчера» и склеивалась со
    // вчерашней в одну точку.
    const day = localYmd(w.performed_at)
    if (!day) continue
    for (const e of mainEntries(w)) {
      const id = e.exercise?.id ?? e.exercise_id
      if (id !== exerciseId) continue
      if (!isCurrentUnit(e, shape)) continue
      const sets = e.sets ?? []
      if (sets.length === 0) continue
      const rec = byDay.get(day) ?? { day, sets: [], workoutIds: [] }
      if (w.id && !rec.workoutIds.includes(w.id)) rec.workoutIds.push(w.id)
      rec.sets.push(...sets)
      byDay.set(day, rec)
    }
  }
  const series = Array.from(byDay.values())
    .map((rec) => ({
      ...rec,
      // Ведущий показатель за день = лучший единичный подход (как и рекорд):
      // для весовых — макс. вес, для своего веса/времени — макс. повторов/секунд.
      // 1ПМ (orm) считаем отдельно — вторичное число, на рекорды не влияет.
      ...bestSetResult(weighted || distance ? 'weight' : shape?.metric === 'reps' ? 'reps' : 'time', rec.sets),
      orm: weighted ? bestOneRepMax(rec.sets) : 0,
    }))
    .sort((a, b) => cmpIsoAsc(a.day, b.day))

  let running = { value: 0 }
  let prev = null
  for (const p of series) {
    p.isPr = compareResults(p, running) > 0
    if (p.isPr) running = p
    // Направление относительно предыдущей сессии: для подсветки прогресса/
    // регресса (ТЗ 4.2). Первая точка — старт, считаем «рост».
    const delta = prev ? compareResults(p, prev) : 1
    p.dir = delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat'
    prev = p
  }
  return series
}

// Размах значений ряда (max − min). Нужен графику: линию красим SVG-градиентом в
// координатах objectBoundingBox, а у полностью ГОРИЗОНТАЛЬНОЙ линии (все значения
// равны — напр. два раза один вес) высота bbox = 0 → браузер не рисует такой
// градиентный штрих, и линия «пропадает» (остаются только точки). При нулевом
// размахе экран берет сплошной цвет вместо градиента. Пустой/одноточечный ряд → 0.
export function seriesValueSpread(series) {
  const arr = series ?? []
  if (arr.length < 2) return 0
  let mn = Infinity
  let mx = -Infinity
  for (const p of arr) {
    const v = Number(p?.value) || 0
    if (v < mn) mn = v
    if (v > mx) mx = v
  }
  return mx - mn
}

// В номере блока нет массы. Не приписываем ему килограммы.
export function workingLoad(sets) {
  return sets.reduce((total, set) => total + (set.load_input?.unit === 'block' ? 0 : setTonnage('weight', set)), 0)
}

// Период уже отфильтрован. На границе учитываем только попавшие в него дни.
export function groupProgress(days, tonnage, weekly) {
  if (!weekly && !tonnage) return days
  const groups = new Map()
  for (const point of days) {
    const date = new Date(point.day + 'T12:00:00')
    if (weekly) date.setDate(date.getDate() - (date.getDay() + 6) % 7)
    const day = localYmd(date)
    const g = groups.get(day) ?? { day, value: 0, sets: [], workoutIds: [], orm: 0 }
    if (tonnage) {
      const sets = point.sets.filter(s => s.load_input?.unit !== 'block')
      if (!sets.length) continue
      g.value += workingLoad(sets)
      g.sets.push(...sets)
    } else {
      g.value = Math.max(g.value, point.value)
      g.orm = Math.max(g.orm, point.orm)
      g.isPr ||= point.isPr
      g.sets.push(...point.sets)
    }
    g.workoutIds.push(...point.workoutIds)
    groups.set(day, g)
  }
  let prev
  return Array.from(groups.values(), row => {
    if (tonnage) row.value = Math.round(row.value * 100) / 100
    row.dir = prev === row.value ? 'flat' : prev > row.value ? 'down' : 'up'
    prev = row.value
    return row
  })
}
