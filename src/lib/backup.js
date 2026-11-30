// ============================================================================
// Полный бэкап личных данных: «Скачать все мои данные» + «Восстановить из файла»
// (Профиль → Настройки). Чистые функции БЕЗ Dexie/React/сети — DB-обвязка живет
// в src/db/backup.js.
//
// ЗАЧЕМ. Часть пользовательских сущностей лежит ТОЛЬКО локально (см. AGENTS.md:
// badges_/prog_ в персональной meta) и теряется при смене устройства или чистке
// браузера. Файл-снимок закрывает этот класс страхов, не трогая схему Dexie и
// синхронизацию.
//
// ЧТО ВНУТРИ: тренировки (тем же чистильщиком, что и обычный экспорт истории —
// cleanWorkoutForExport), цели, бейджи, настройки автопрогрессии, оценки «как пошло»
// (RPE, lib/rpe.js), избранные упражнения и выбранный акцент (с v6.7.x — до этого
// новые роды fav/accent в файл не попадали, РЕВЬЮ-КОДА-2026-10-02) + флаг
// приватности (справочно), свои шаблоны и личные упражнения. Старые файлы
// без новых полей импортируются как раньше.
//
// СЕМАНТИКА ИМПОРТА — «только добавить недостающее» (см. planImport): ничего
// существующего не перезаписываем и не удаляем. Повторный импорт того же файла
// идемпотентен (дедуп по id тренировки / exerciseId цели / id бейджа).
//
// ФЛАГ ПРИВАТНОСТИ НЕ ВОССТАНАВЛИВАЕТСЯ: priv_${id} — зеркало серверного
// my_is_private, его переписывает ближайший pull. Кладем в файл только чтобы
// снимок был полным для глаз человека.
// ============================================================================
import { localYmd } from './calendar.js'
import { cleanWorkoutForExport, downloadJson } from './exportWorkout.js'
import { cleanTemplateForExport } from './exportTemplate.js'
import { phaseValue } from './workoutPhases.js'
import { savableSet } from './setLimits.js'
import { normMetric } from './metric.js'
import { mergeRpe } from './rpe.js'
import { normalizeFavs } from './favorites.js'
import { parseAccent } from './accent.js'
import { normalizeBody, compactBody } from './body.js'

export const BACKUP_SCHEMA = 'full-backup/v1'

// Ошибка разбора файла с человекочитаемым текстом (показываем прямо в тосте).
export class BackupError extends Error {
  constructor(message) {
    super(message)
    this.name = 'BackupError'
  }
}

// ------------------------------- сборка ------------------------------------

// Снимок для выгрузки. `data` — уже собранное состояние из Dexie:
//   { userId, userName, workouts, goals, badges, prog, rpe, fav, accent, priv, body }
export function buildBackup(data, appVersion = 'dev', now = new Date()) {
  const at = now instanceof Date ? now : new Date(now)
  const d = data ?? {}
  return {
    app: 'Журнал тренировок',
    schema: BACKUP_SCHEMA,
    app_version: appVersion,
    exported_at: Number.isNaN(at.getTime()) ? null : at.toISOString(),
    // Владелец снимка: импорт в ЧУЖУЮ учетку запрещен (см. assertSameOwner) —
    // id тренировок на сервере принадлежат автору, чужой upsert упрется в
    // проверку владельца и уедет в dead-letter.
    user: { id: d.userId ?? null, name: d.userName ?? null },
    counts: {
      workouts: (d.workouts ?? []).length,
      goals: (d.goals ?? []).filter((g) => !g?._deleted).length,
      badges: Object.keys(d.badges ?? {}).length,
    },
    workouts: (d.workouts ?? []).map(cleanWorkoutForExport),
    templates: (d.templates ?? []).map(cleanTemplateForExport),
    exercises: (d.exercises ?? []).map((e) => sanitizeFileExercise(e, e.id)),
    // Цели — без служебного _dirty (он про очередь отправки, не про данные).
    goals: (d.goals ?? [])
      .filter((g) => g && !g._deleted)
      .map((g) => ({
        exerciseId: g.exerciseId,
        exerciseName: g.exerciseName ?? '—',
        metric: normMetric(g.metric),
        targetWeight: g.targetWeight,
        targetReps: g.targetReps ?? null,
        achievedAt: g.achievedAt ?? null,
      })),
    badges: d.badges ?? {},
    // Оценки «как пошло»: { [workoutId]: { at, ex: { [exerciseId]: feel } } }.
    // Отдельной картой, как и в meta (в документе тренировки их нет, см. lib/rpe.js).
    rpe: d.rpe ?? {},
    settings: {
      progression: d.prog ?? null,
      // Избранные упражнения (род fav): массив id, свежие сверху.
      favorites: normalizeFavs(d.fav),
      // Выбранный акцент (род accent): { id, hue, by }. Только СВОЙ (by === владелец
      // снимка) — чужой/«ничей» цвет в файл не кладем (см. hooks/useAccentSync).
      accent: ownAccent(d.accent, d.userId),
      // «Вес и замеры» (род body): живые записи, цель, выбор обхватов, «Скрыть цифры».
      body: exportBody(d.body),
      // Справочно, при импорте игнорируется (см. шапку файла).
      is_private: d.priv == null ? null : Boolean(d.priv),
    },
  }
}

function exportBody(v) {
  if (v == null) return null
  const b = normalizeBody(v)
  return { v: 1, entries: b.entries.filter((e) => !e.del), goal: b.goal, fields: b.fields, hide: b.hide }
}

function ownAccent(v, userId) {
  if (!v || typeof v !== 'object' || userId == null) return null
  if (String(v.by) !== String(userId)) return null
  return { id: v.id, hue: v.hue ?? null, by: String(userId) }
}

// YYYY-MM-DD из даты/ISO ('' если не распарсилось). Копия из exportWorkout.js —
// там она не экспортируется, а тянуть ради трех строк новый общий модуль дороже.
function ymd(d) {
  const t = d instanceof Date ? d : new Date(d)
  return localYmd(t) // местный день: ночью UTC-дата — еще «вчера»
}

// Имя файла бэкапа: backup-YYYY-MM-DD.json (дата выгрузки).
export function backupFilename(now = new Date()) {
  return `backup-${ymd(now) || 'export'}.json`
}

// Браузерная выгрузка снимка (переиспользует downloadJson из exportWorkout.js; промис — его итог).
export function downloadBackup(data, appVersion = 'dev', now = new Date()) {
  return downloadJson(buildBackup(data, appVersion, now), backupFilename(now))
}

// ------------------------------- разбор ------------------------------------

// Текст файла → снимок. Кидает BackupError с внятным текстом на любом мусоре:
// пользователь может выбрать не тот файл (экспорт одной тренировки, шаблоны,
// вообще не JSON), и молчаливое «ничего не произошло» тут хуже ошибки.
export function parseBackup(text) {
  let obj
  try {
    obj = JSON.parse(String(text ?? ''))
  } catch {
    throw new BackupError('Это не JSON-файл.')
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new BackupError('Файл не похож на выгрузку приложения.')
  }
  if (obj.schema !== BACKUP_SCHEMA) {
    // Частый промах: подсунули экспорт истории или шаблонов.
    const hint =
      obj.schema === 'workouts-export/v1'
        ? ' Это выгрузка тренировок, а не полный бэкап.'
        : obj.schema === 'templates-export/v1'
          ? ' Это выгрузка шаблонов, а не полный бэкап.'
          : ''
    throw new BackupError(`Нужен файл полного бэкапа.${hint}`)
  }
  for (const field of ['workouts', 'templates', 'exercises', 'goals']) {
    if (obj[field] != null && !Array.isArray(obj[field])) throw new BackupError('В файле поврежден список записей.')
  }
  return obj
}

// Проверка владельца: восстанавливаем только в СВОЮ учетку. Снимок без user.id
// (совсем старый/рукописный) пропускаем — сверять не с чем.
export function assertSameOwner(snapshot, userId) {
  const owner = snapshot?.user?.id ?? null
  if (owner && userId && String(owner) !== String(userId)) {
    throw new BackupError(
      `Файл принадлежит другому пользователю${snapshot.user.name ? ` (${snapshot.user.name})` : ''}.`
    )
  }
}

// ------------------------------- импорт ------------------------------------

// Достать упражнение по id из локального справочника. Принимает Map или обычный
// объект — чтобы вызывающему не навязывать форму.
function lookupExercise(exercises, id) {
  if (!exercises || id == null) return null
  if (typeof exercises.get === 'function') return exercises.get(id) ?? null
  return exercises[id] ?? null
}

// Одна запись снимка → запись для saveWorkout. Упражнение берем из ЛОКАЛЬНОГО
// справочника (там полная форма: submuscle/secondary/is_bench_lift), снимок —
// фолбэк для упражнений, которых на устройстве нет. Для подходов явно записанная метрика снимка приоритетна.
// Поля упражнения из ФАЙЛА — только по белому списку и с обрезкой (ревью 06.10.2026,
// п. 7): файл мог быть отредактирован руками, а запись пойдет в справочник и синк.
function sanitizeFileExercise(x, id) {
  const str = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
  return {
    id,
    name: str(x?.name, 80) ?? '—',
    muscle_group: str(x?.muscle_group, 40),
    submuscle: str(x?.submuscle, 40),
    secondary: Array.isArray(x?.secondary) ? x.secondary.filter((v) => typeof v === 'string').slice(0, 8) : [],
    metric: normMetric(x?.metric),
    is_bench_lift: x?.is_bench_lift === true,
  }
}

function importExercise(e, exercises) {
  const id = e?.exercise?.id ?? e?.exercise_id ?? null
  if (!id || typeof id !== 'string' || id.length > 64) return null
  return lookupExercise(exercises, id) ?? sanitizeFileExercise(e?.exercise, id)
}

function importEntry(e, exercises) {
  const catalog = importExercise(e, exercises)
  if (!catalog || !Array.isArray(e.sets)) return null
  // В файле подходы записаны в единицах снимка, даже если каталог уже изменился.
  const exercise = e.exercise?.metric == null ? catalog : { ...catalog, metric: normMetric(e.exercise.metric) }
  const sets = e.sets.map((s) => savableSet(s, exercise.metric)).filter(Boolean)
  if (sets.length === 0) return null
  return { exercise, sets, phase: phaseValue(e.phase) }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function backupCatalog(snapshot, exercises, templateIds) {
  const personal = []
  const templates = []
  const catalog = new Map(exercises)
  const ids = new Set(templateIds)
  let skipped = 0
  for (const e of snapshot.exercises ?? []) {
    if (typeof e?.id !== 'string' || !UUID_RE.test(e.id) || typeof e.name !== 'string' || !e.name.trim()) {
      skipped++
      continue
    }
    if (catalog.has(e.id)) continue
    const exercise = sanitizeFileExercise(e, e.id)
    catalog.set(e.id, exercise)
    personal.push(exercise)
  }
  for (const t of snapshot.templates ?? []) {
    if (typeof t?.id !== 'string' || !UUID_RE.test(t.id) || typeof t.name !== 'string' || !t.name.trim() || !Array.isArray(t.exercises)) {
      skipped++
      continue
    }
    if (ids.has(t.id)) continue
    const entries = t.exercises.map((e) => {
      const exercise = importExercise(e, catalog)
      if (!exercise) return null
      const { sets, reps, weight, set_plan, metric, phase } = e
      return { exercise, sets, reps, weight, set_plan, metric: normMetric(metric ?? exercise.metric), phase: phaseValue(phase) }
    })
    if (!entries.length || entries.some((e) => !e)) {
      skipped++
      continue
    }
    ids.add(t.id)
    templates.push({ id: t.id, name: t.name, is_public: t.is_public === true, exercises: entries })
  }
  return { personal, templates, skipped }
}
const MIN_DATE_MS = Date.UTC(2000, 0, 1)

// Дата тренировки из файла: null — нет даты (как раньше); false — мусор или вне
// диапазона 2000-01-01 … завтра; иначе исходная строка.
function importDate(v, now = Date.now()) {
  if (v == null || v === '') return null
  if (typeof v !== 'string') return false
  const t = Date.parse(v)
  if (!Number.isFinite(t) || t < MIN_DATE_MS || t > now + 86400000) return false
  return v
}

// План импорта «только добавить недостающее». Ничего не перезаписывает.
//
// snapshot — результат parseBackup; current — текущее состояние:
//   { workoutIds: Set|Array, goals: [], badges: {}, prog: undefined|obj,
//     rpe: {}, fav: [], accent: obj|null, body: obj|null, userId, exercises: Map|obj, now?: ms }
//
// Возвращает готовые к записи куски (null — «менять нечего») и счетчики для
// тоста. `workouts` идут в repo.saveWorkout КАК ЕСТЬ, с исходным id — поэтому
// повторный импорт того же файла ничего не добавит.
export function planImport(snapshot, current = {}) {
  const have = new Set(current.workoutIds ?? [])

  // ── тренировки ───────────────────────────────────────────────────────────
  const workouts = []
  let workoutsSkipped = 0
  for (const w of snapshot?.workouts ?? []) {
    // Без id дедуп невозможен: повторный импорт плодил бы копии. Пропускаем.
    // id — только UUID (на сервере id тренировки — uuid: иное легло бы в dead-letter).
    if (!w?.id || !UUID_RE.test(String(w.id))) { workoutsSkipped++; continue }
    // Дата — читаемая и правдоподобная, иначе тренировка уедет в Invalid Date.
    const when = importDate(w.performed_at, current.now)
    if (when === false) { workoutsSkipped++; continue }
    if (have.has(w.id)) continue // уже есть — НЕ трогаем (в т.ч. локально измененную)
    const entries = (Array.isArray(w.entries) ? w.entries : [])
      .map((e) => importEntry(e, current.exercises))
      .filter(Boolean)
    if (entries.length === 0) { workoutsSkipped++; continue }
    have.add(w.id)
    const created = importDate(w.created_at, current.now)
    workouts.push({ id: w.id, performed_at: when, ...(created ? { created_at: created } : {}), entries })
  }

  // ── цели ─────────────────────────────────────────────────────────────────
  // Занятыми считаем и tombstone'ы (_deleted): импорт не должен воскрешать
  // цель, которую пользователь осознанно удалил.
  const curGoals = current.goals ?? []
  const goalKeys = new Set(curGoals.map((g) => String(g?.exerciseId)))
  const addGoals = (snapshot?.goals ?? [])
    .filter((g) => g?.exerciseId && !goalKeys.has(String(g.exerciseId)))
    .map((g) => ({
      exerciseId: g.exerciseId,
      exerciseName: g.exerciseName ?? '—',
      metric: normMetric(g.metric),
      targetWeight: g.targetWeight,
      targetReps: g.targetReps ?? null,
      achievedAt: g.achievedAt ?? null,
      // _dirty:1 — синк отправит восстановленную цель на сервер (ее увидит бот).
      _dirty: 1,
    }))

  // ── бейджи ───────────────────────────────────────────────────────────────
  const badges = mergeBadgesForImport(current.badges, snapshot?.badges)
  const badgesCount = badges ? Object.keys(badges).length - Object.keys(current.badges ?? {}).length : 0

  // ── настройки автопрогрессии ─────────────────────────────────────────────
  const prog = mergeProgForImport(current.prog, snapshot?.settings?.progression)

  // ── избранное и акцент (могут отсутствовать в старых файлах) ─────────────
  const fav = mergeFavsForImport(current.fav, snapshot?.settings?.favorites)
  const favCount = fav ? fav.length - normalizeFavs(current.fav).length : 0
  const accent = accentForImport(current.accent, snapshot?.settings?.accent, current.userId ?? snapshot?.user?.id)
  const body = mergeBodyForImport(current.body, snapshot?.settings?.body)
  const bodyCount = body ? body.entries.length - normalizeBody(current.body).entries.length : 0

  // ── оценки «как пошло» ───────────────────────────────────────────────────
  // Объединение с приоритетом ТЕКУЩИХ оценок (mergeRpe, preferLocal): добавляем
  // только пары (тренировка, упражнение), которых на устройстве еще нет.
  const curRpe = current.rpe ?? {}
  const mergedRpe = mergeRpe(curRpe, snapshot?.rpe ?? {}, true)
  const rpeCount = countFeels(mergedRpe) - countFeels(curRpe)
  const rpe = rpeCount > 0 ? mergedRpe : null

  return {
    workouts,
    goals: addGoals.length ? [...curGoals, ...addGoals] : null,
    badges,
    prog,
    rpe,
    fav,
    accent,
    body,
    counts: {
      workouts: workouts.length,
      workoutsSkipped,
      goals: addGoals.length,
      badges: badgesCount,
      prog: prog ? 1 : 0,
      rpe: Math.max(0, rpeCount),
      fav: Math.max(0, favCount),
      accent: accent ? 1 : 0,
      body: Math.max(0, bodyCount),
    },
  }
}

// Слияния «только добавить недостающее» по отдельным родам. Экспортируются, чтобы
// DB-слой мог повторить слияние по СВЕЖЕМУ значению внутри транзакции записи
// (updateSyncedMeta), а не писать результат, посчитанный по снимку до await.
// null — менять нечего.

// Бейджи: добавляем только отсутствующие вехи.
export function mergeBadgesForImport(curBadges, snapBadges) {
  const cur = curBadges && typeof curBadges === 'object' ? curBadges : {}
  const add = {}
  for (const [id, rec] of Object.entries(snapBadges ?? {})) {
    if (!rec || typeof rec !== 'object' || !rec.at) continue
    if (cur[id]) continue
    // backfilled:true — восстановленная веха историческая: не должна всплывать
    // непрочитанным на колокольчике и праздничным тостом (см. db/badges.js).
    add[id] = { at: rec.at, backfilled: true, ...(typeof rec.name === 'string' ? { name: rec.name } : {}) }
  }
  return Object.keys(add).length ? { ...cur, ...add } : null
}

// Настройки автопрогрессии: добавляем упражнения, которых нет в текущих.
export function mergeProgForImport(curProg, snapProg) {
  if (!snapProg || typeof snapProg !== 'object') return null
  const cur = curProg && typeof curProg === 'object' ? curProg : null
  const byExercise = { ...(cur?.byExercise ?? {}) }
  let added = 0
  for (const [exId, cfg] of Object.entries(snapProg.byExercise ?? {})) {
    if (byExercise[exId] || !cfg || typeof cfg !== 'object') continue
    byExercise[exId] = cfg
    added++
  }
  // Глобальный тумблер восстанавливаем ТОЛЬКО если настроек еще не было
  // вообще — иначе перетерли бы текущий выбор пользователя.
  const enabled = cur ? cur.enabled !== false : snapProg.enabled !== false
  return added > 0 || !cur ? { enabled, byExercise } : null
}

// Избранное: текущий список остается как есть (порядок — выбор человека), из файла
// дописываются в конец только отсутствующие id (в пределах FAV_LIMIT).
export function mergeFavsForImport(curFav, snapFav) {
  const cur = normalizeFavs(curFav)
  const next = normalizeFavs([...cur, ...normalizeFavs(snapFav)])
  return next.length > cur.length ? next : null
}

// Акцент: восстанавливаем, только если своего выбора в учетке еще нет (не
// перетираем текущий) и значение в файле — свое (by === userId) или «ничье»
// (файл старой версии без by — тогда ставим by: userId, файл-то наш: владельца
// проверил assertSameOwner). Чужой by — пропускаем: useAccentSync его все равно
// не применит, а в учетке он был бы мусором.
export function accentForImport(curAccent, snapAccent, userId) {
  if (userId == null || !snapAccent || typeof snapAccent !== 'object') return null
  if (snapAccent.by != null && String(snapAccent.by) !== String(userId)) return null
  if (curAccent && typeof curAccent === 'object' && String(curAccent.by) === String(userId)) return null
  const p = parseAccent(JSON.stringify(snapAccent))
  return { id: p.id, hue: p.hue, by: String(userId) }
}

// «Вес и замеры»: дописываем записи, которых нет по id (надгробие тоже «есть» — удаленное
// не воскресает). Цель, выбор обхватов и «Скрыть цифры» — только если в учетке еще пусто.
export function mergeBodyForImport(curBody, snapBody, today) {
  if (!snapBody || typeof snapBody !== 'object') return null
  const cur = normalizeBody(curBody)
  const snap = normalizeBody(snapBody)
  const have = new Set(cur.entries.map((e) => e.id))
  const add = snap.entries.filter((e) => !e.del && !have.has(e.id))
  const fresh = !cur.entries.length && !cur.goal && !cur.fields.length
  if (!add.length && !(fresh && (snap.goal || snap.fields.length))) return null
  return compactBody({
    ...cur,
    entries: [...cur.entries, ...add],
    ...(fresh ? { goal: snap.goal, fields: snap.fields, hide: snap.hide, at: new Date().toISOString() } : {}),
  }, today)
}

// Сколько оценок (пар тренировка × упражнение) в карте RPE.
function countFeels(map) {
  let n = 0
  // Надгробия снятых оценок (null, см. lib/rpe.js) оценками не считаем.
  for (const rec of Object.values(map ?? {})) {
    n += Object.values(rec?.ex ?? {}).filter((f) => f != null).length
  }
  return n
}

// Короткий человеческий итог импорта для тоста. Пусто → «все уже на месте».
export function describeImport(counts) {
  const c = counts ?? {}
  const parts = []
  if (c.workouts) parts.push(`тренировок: ${c.workouts}`)
  if (c.templates) parts.push(`шаблонов: ${c.templates}`)
  if (c.exercises) parts.push(`личных упражнений: ${c.exercises}`)
  if (c.goals) parts.push(`целей: ${c.goals}`)
  if (c.badges) parts.push(`достижений: ${c.badges}`)
  if (c.rpe) parts.push(`оценок «как пошло»: ${c.rpe}`)
  if (c.fav) parts.push(`избранных упражнений: ${c.fav}`)
  if (c.body) parts.push(`записей веса и замеров: ${c.body}`)
  if (c.prog) parts.push('настройки прогрессии')
  if (c.accent) parts.push('цвет оформления')
  if (parts.length === 0) return c.failed ? 'Из файла не добавлено ни одной записи.' : 'Все из файла уже было в приложении.'
  return `Добавлено — ${parts.join(', ')}.`
}
