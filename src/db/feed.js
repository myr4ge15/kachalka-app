// ============================================================================
// Общая лента тренировок друзей (ТЗ §4.3, §7 — MVP).
//
// Это read-only витрина: последние тренировки ВСЕХ участников, отсортированные
// по времени. В отличие от `workouts` (только свои записи, с правкой и очередью
// синхронизации) лента ничего не пишет на сервер — только тянет и кэширует.
//
// Офлайн-first: экран читает из локального кэша `feed` (мгновенно и работает без
// сети), а `fetchFeed()` в фоне обновляет снимок с сервера. Отметки рекордов
// считаются на клиенте по загруженному окну ленты.
// ============================================================================
import { phaseValue } from '../lib/workoutPhases.js'
import { storedSet, personalLoadGain } from '../lib/setLoad.js'
import { withPhase } from './phaseColumn.js'
import { recordKey, trackPersonalBest } from '../lib/records.js'
import { currentExerciseShapes, entryUnitMetric, mainEntries, workoutChronology } from '../lib/entries.js'
import { supabase, isConfigured, hasSession } from './supabase.js'
import { withTimeout } from '../lib/withTimeout.js'
import { db, getMeta, setMeta } from './local.js'
import { getCachedUser } from './repo.js'
import { cmpIsoAsc } from '../lib/cmp.js'
import { normMetric, setTonnage } from '../lib/metric.js'
import { applyReactionQueue } from '../lib/reactions.js'
import { rosterSignature } from '../lib/pullWatermark.js'
import { loadComments, overlayRecentComments } from './comments.js'
import { refreshCommentReactions } from './commentReactions.js'

// Сколько последних тренировок показываем в ленте.
const FEED_LIMIT = 50
// Сигнатура окна ленты (id + max updated_at по видимым 50 строкам) в meta. Пока
// она не изменилась — тяжелый вложенный join (workout_exercises→exercise→sets)
// НЕ тянем: реакции обновляем поверх кэша дешевым отдельным запросом.
export const FEED_SIG = 'sig_feed'
// Сигнатура справочника упражнений — ее пишет pull справочника (db/sync/pull.js
// SIG_EXERCISES), он идет в syncNow раньше fetchFeed. Входит в сигнатуру ленты
// (v8.2.1): переименование/слияние упражнения не двигает workouts.updated_at (и не
// должно — на workouts триггеры Telegram/пушей), и лента до чужой новой тренировки
// показывала старые названия (инцидент 14.10: чистка справочника, тренировка Ильи).
const EXERCISES_SIG = 'sig_exercises'

// Тянем тренировку целиком, плюс имя автора (join users). Связь users указываем
// ЯВНО по FK-констрейнту workouts_user_id_fkey: после появления таблицы reactions
// (ссылается и на workouts, и на users) у PostgREST стало ДВА пути workouts↔users
// (прямой + через reactions), и неявный `users(...)` падает с «more than one
// relationship was found». Явный `!fk` снимает неоднозначность.
export const SELECT_FEED =
  'id, performed_at, created_at, user_id, ' +
  'user:users!workouts_user_id_fkey(id, name), ' +
  'workout_exercises(id, position, exercise_id, historical_metric, phase, ' +
  'exercise:exercises(id, name, muscle_group, is_bench_lift, is_female_lift, metric), ' +
  'sets(id, set_number, load_input, weight, reps))'

// server row → элемент ленты (денормализованный, с готовой сводкой).
// Экспортируется для тестов (чистая функция, поведение не зависит от сети/БД).
export function rowToItem(w) {
  const entries = [...(w.workout_exercises ?? [])]
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((we) => {
      const sets = [...(we.sets ?? [])]
        .sort((a, b) => (a.set_number ?? 0) - (b.set_number ?? 0))
        .map(storedSet)
      return {
        exercise_id: we.exercise_id,
        name: we.exercise?.name ?? '—',
        muscle_group: we.exercise?.muscle_group ?? null,
        is_bench_lift: Boolean(we.exercise?.is_bench_lift),
        is_female_lift: Boolean(we.exercise?.is_female_lift),
        metric: normMetric(we.historical_metric ?? we.exercise?.metric),
        sets,
        ...(phaseValue(we.phase) ? { phase: phaseValue(we.phase) } : {}), // разминка/заминка (23.10.2026)
      }
    })

  // Сводка для подвала карточки. Тоннаж — только по весовым подходам (у reps/time
  // weight=0, поэтому слагаемое и так 0; формула остается прежней).
  const exCount = entries.length
  const setCount = entries.reduce((n, e) => n + e.sets.length, 0)
  const tonnage = entries.reduce(
    // Только весовые подходы: у reps/time weight=0, а у дистанции в weight км (v6.12.0).
    (sum, e) => sum + e.sets.reduce((s, x) => s + setTonnage(e.metric, x), 0),
    0
  )

  return {
    id: w.id,
    user_id: w.user_id,
    user_name: w.user?.name ?? 'Кто-то',
    performed_at: w.performed_at,
    created_at: w.created_at,
    entries,
    exCount,
    setCount,
    tonnage: Math.round(tonnage),
    prs: [], // заполняется в computePrs()
    reactions: [], // [{ user_id, name, kind }] — заполняется в attachReactions()
    comments: [], // lib/comments.js normComment — заполняется в attachComments()
  }
}

// Догрузить реакции для окна ленты и приклеить к элементам. Отдельным запросом
// (а не вложенным select) — проще и не зависит от RLS-join. Таблицы reactions
// может еще не быть на сервере (поэтапная раскатка) → тихо оставляем пусто.
export async function attachReactions(items) {
  if (items.length === 0) return
  const ids = items.map((i) => i.id)
  try {
    const res = await withTimeout(
      supabase
        .from('reactions')
        .select('workout_id, user_id, kind, created_at, user:users!reactions_user_id_fkey(name)')
        .in('workout_id', ids)
    )
    if (res.error || !res.data) return
    const byWorkout = new Map()
    for (const r of res.data) {
      if (!byWorkout.has(r.workout_id)) byWorkout.set(r.workout_id, [])
      byWorkout.get(r.workout_id).push({
        user_id: r.user_id,
        name: r.user?.name ?? '—',
        kind: r.kind,
        created_at: r.created_at ?? null, // для уведомлений о реакциях (водяной знак времени)
      })
    }
    for (const item of items) item.reactions = byWorkout.get(item.id) ?? []
  } catch { /* нет таблицы/офлайн — карточки без реакций */ }
}

// Комментарии окна (19.10.2026, PLAN-comments.md): один вызов comments_for на все
// карточки. Сбой, офлайн, сервер без функции — оставляем то, что было в элементах
// (у свежих из сети — комментарии из кэша, их подкладывает fetchFeed), и false.
export async function attachComments(items) {
  if (items.length === 0) return true
  let ok = false
  try {
    const byWorkout = await loadComments(items.map((i) => i.id))
    if (byWorkout) {
      for (const item of items) item.comments = byWorkout.get(item.id) ?? []
      ok = true
    }
  } catch { /* офлайн — как было */ }
  overlayRecentComments(items)
  return ok
}

// Комментарии из прежнего снимка — новым элементам (тяжелый join их не несет).
export function carryComments(items, prev) {
  const byId = new Map((prev ?? []).map((i) => [i.id, i.comments]))
  for (const item of items) if (!item.comments?.length && byId.get(item.id)?.length) item.comments = byId.get(item.id)
}

// Стабильный отпечаток реакций и комментариев окна ленты (порядок элементов уже задан сортировкой).
export function reactionsKey(items) {
  return JSON.stringify(
    (items ?? []).map((i) => [
      i.id,
      // сервер отдает реакции без гарантии порядка — сортируем, чтобы не писать зря
      (i.reactions ?? [])
        .map((r) => [String(r.user_id), String(r.kind), r.name ?? null, r.created_at ?? null])
        .sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1])),
      // текст, метка правки и ❤️ — иначе правка/лайк с другого устройства не перезапишут кэш (9.5.3);
      // «кому ответ» — удаление исходного меняет цитату; виды реакций (1.2.0 э2) — смена ❤️ на 🔥
      // не меняет ни счетчик, ни «моя есть» (аудит сервера 20.10.2026)
      (i.comments ?? []).map((c) => [c.id, c.name, c.known, c.avatar_url ?? null, c.body, c.edited_at ?? null,
        c.like_count ?? 0, Boolean(c.liked), c.reply_to ?? null, c.reply_to_name ?? null,
        Object.entries(c.reactions ?? {}).filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b)),
        c.my_reaction ?? null]),
    ])
  )
}

// Отметки новых рекордов в ленте (ТЗ §4.3).
// Идем по всему окну ленты в хронологическом порядке и для каждого автора
// отдельно отслеживаем лучший ВЕДУЩИЙ показатель по упражнению (вес для weight,
// макс. повторов/секунд для reps/time). Если в тренировке упражнение превысило
// прежний максимум этого автора (в пределах окна) — это рекорд. Рекорд = лучший
// единичный подход (а не расчетный 1ПМ).
// baseline — лучшие результаты ДО окна (fetchPrBaseline, 16.10): без него рекорды
// считались только по окну FEED_LIMIT, и старый результат, выпавший из окна, давал
// ложный кубок (обращение fb_b85b578b: «Махи 8 кг» уже были, бот промолчал верно).
// Нет baseline (офлайн, старый сервер) — как раньше, по окну.
// Экспортируется для тестов (чистая функция; мутирует item.prs на месте).
export function computePrs(items, baseline = null, earlierLoads = new Map()) {
  const byUser = new Map()
  const shapes = currentExerciseShapes(items)
  for (const [uid, before] of baseline ?? []) {
    const best = new Map()
    for (const [id, value] of before) {
      best.set(recordKey(id, shapes.get(id)?.metric), { value })
    }
    byUser.set(uid, best)
  }
  const chronological = [...items].sort(workoutChronology)
  const previousSessions = new Map()
  for (const item of chronological) {
    item.prs = []
    let best = byUser.get(item.user_id)
    if (!best) {
      best = new Map()
      byUser.set(item.user_id, best)
    }
    for (const e of mainEntries(item)) {
      const metric = entryUnitMetric(e, shapes.get(e.exercise_id)?.metric)
      const key = JSON.stringify([item.user_id, e.exercise_id])
      const prior = previousSessions.get(key) ?? earlierLoads.get(JSON.stringify([item.id, e.exercise_id]))
      const gain = metric === 'weight' && personalLoadGain(e.sets, prior)
      if (gain) e.loadGain = gain
      else delete e.loadGain
      previousSessions.set(key, e.sets)
      const record = trackPersonalBest(best, e.exercise_id, metric, e.sets)
      if (record) item.prs.push({
        name: e.name, metric, value: record.value,
        ...(record.load || record.prevLoad ? { load: record.load } : {}),
      })
    }
  }
}

// Лучшие ведущие показатели (участник → упражнение → значение) ДО самой ранней
// тренировки окна — серверный feed_pr_baseline (только видимые участники). Сбой,
// офлайн, сервер без функции — null: computePrs посчитает по окну, как раньше.
export async function fetchPrBaseline(items) {
  if (!items?.length) return null
  const oldest = items.reduce((m, i) => (cmpIsoAsc(i.performed_at, m) < 0 ? i.performed_at : m), items[0].performed_at)
  const users = [...new Set(items.map((i) => i.user_id))]
  try {
    const res = await withTimeout(supabase.rpc('feed_pr_baseline', { p_before: oldest, p_user_ids: users }))
    if (res.error || !Array.isArray(res.data)) return null
    return baselineMap(res.data)
  } catch {
    return null
  }
}

async function previousLoads(items) {
  const seen = new Set()
  const ids = new Set()
  for (const item of [...items].sort(workoutChronology)) {
    for (const entry of mainEntries(item)) {
      const key = JSON.stringify([item.user_id, entry.exercise_id])
      if (!seen.has(key) && entry.sets?.some(s => s.load_input)) ids.add(item.id)
      seen.add(key)
    }
  }
  if (!ids.size) return new Map()
  const res = await withTimeout(supabase.rpc('feed_previous_loads', { p_workout_ids: [...ids] }))
  if (res.error) throw res.error
  return new Map((res.data ?? []).map(row => [JSON.stringify([row.workout_id, row.exercise_id]), row.previous_sets]))
}

// Строки feed_pr_baseline → Map(user_id → Map(exercise_id → best)).
export function baselineMap(rows) {
  const out = new Map()
  for (const r of rows ?? []) {
    const best = Number(r?.best)
    if (!r?.user_id || !r?.exercise_id || !(best > 0)) continue
    if (!out.has(r.user_id)) out.set(r.user_id, new Map())
    out.get(r.user_id).set(r.exercise_id, best)
  }
  return out
}

// Обновить снимок ленты с сервера. Тихо выходит офлайн / без конфигурации.
// userId — текущий пользователь: нужен, чтобы наложить его локальную очередь
// реакций (reaction_outbox) на свежий снимок (оптимистичные тапы не пропадают).
// d — явный инстанс базы (движок синка захватывает его на входе, см. syncNow):
// иначе при смене учетки посреди сетевого запроса снимок ленты A мог бы записаться
// в базу B (кросс-протечка ленты). При свопе d уже закрыт → transaction бросит,
// вызов обернут в try/catch в syncNow.
export async function fetchFeed(userId, d = db, { refreshRecords = false } = {}) {
  if (!isConfigured || !navigator.onLine) return
  // Не читаем `workouts`, пока не поднята настоящая сессия: иначе запрос уходит
  // ролью `anon` (после auth-harden у нее нет грантов) → «permission denied for
  // table workouts». Тихо выходим, как при офлайне; повторно дернет либо poll
  // синка, либо ре-триггер по onAuthStateChange (SIGNED_IN), см. sync.startSync.
  if (!(await hasSession(userId))) return

  // Дешевая проба окна ленты (id + updated_at по тем же 50 строкам). Тяжелый
  // вложенный join тянем ТОЛЬКО когда окно изменилось (новая/правленая/удаленная
  // тренировка → меняется набор id или max updated_at). В устоявшемся состоянии
  // (обычный случай при поллинге раз в 20–60 c) этого не происходит — и мы вместо
  // тяжелого join'а берем кэш ленты. Реакции обновляем ВСЕГДА (легкий отдельный
  // запрос ниже): чужой лайк должен появляться без правки самой тренировки.
  const probe = await withTimeout(
    supabase
      .from('workouts')
      .select('id, updated_at, user:users!workouts_user_id_fkey(name)')
      .order('performed_at', { ascending: false })
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(FEED_LIMIT)
  )
  if (probe.error) throw probe.error
  // |pr:3 — версия правила кубков (16.10, база до окна): после обновления кэш пересчитается один раз.
  const names = JSON.stringify((probe.data ?? []).map((w) => [w.id, w.user?.name]))
  const sig = names + '|' + rosterSignature(probe.data ?? []) + '|ex:' + ((await getMeta(EXERCISES_SIG, d)) ?? '') + '|pr:3|loads:1'
  const changed = sig !== (await getMeta(FEED_SIG, d))

  let items
  if (changed) {
    const res = await withPhase(SELECT_FEED, (sel) => supabase
      .from('workouts')
      .select(sel)
      .order('performed_at', { ascending: false })
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(FEED_LIMIT))
    if (res.error) throw res.error
    items = (res.data ?? []).map(rowToItem)
    carryComments(items, await d.feed.toArray())
  } else {
    // Окно ленты не изменилось — берем готовый кэш (тот же порядок «свежее сверху»,
    // с уже посчитанными prs) и лишь переналожим свежие реакции. Кэш пуст (первый
    // прогон/сброс) → sig не совпал бы, сюда мы бы не попали.
    items = await d.feed.toArray()
    items.sort((a, b) => workoutChronology(b, a))
  }
  // Снимок реакций кэша ДО переналожения (attachReactions мутирует элементы): при
  // неизменном окне по нему решаем, есть ли что писать вообще.
  const reactionsBefore = changed ? null : reactionsKey(items)
  let recordsChanged = false
  let baselineReady = false
  const readySig = await getMeta('feed_pr_ready', d)
  if (changed || refreshRecords || readySig !== sig) {
    const [baseline, loads] = await Promise.all([fetchPrBaseline(items), previousLoads(items).catch(() => null)])
    baselineReady = (Boolean(baseline) && Boolean(loads)) || !items.length
    if (changed || baselineReady) {
      const recordState = () => JSON.stringify(items.map(item => [item.prs, item.entries?.map(e => e.loadGain)]))
      const before = recordState()
      computePrs(items, baseline, loads ?? new Map())
      recordsChanged = before !== recordState()
    }
    if (!baselineReady && !changed && readySig === sig) await setMeta('feed_pr_ready', null, d)
  }
  const opsBefore = await readReactionOps(d)
  // Реакции на МОИ комментарии (для «Уведомлений», 26.10.2026) — тем же заходом, свой кэш в meta.
  await Promise.all([attachReactions(items), attachComments(items), refreshCommentReactions(userId, d)])

  // Оптимистичная очередь реакций поверх серверного снимка: еще не отправленные
  // (или отправляемые прямо сейчас) МОИ тапы не должны пропадать при перезаписи кэша.
  const finalItems = await overlayReactionOps(items, opsBefore, userId, d)

  // Окно не изменилось и реакции те же — кэш не трогаем. Иначе clear+bulkPut на
  // каждом поллинге (20–60 c) будил все useLiveQuery по ленте, включая счетчик
  // уведомлений в шапке с пересчетом инсайтов по всей истории.
  if (!changed && !recordsChanged && reactionsKey(finalItems) === reactionsBefore) {
    if (baselineReady && readySig !== sig) await setMeta('feed_pr_ready', sig, d)
    return
  }

  // Успешный ответ (в т.ч. ПУСТОЙ) применяем целиком: сетевые/серверные сбои
  // уходят в throw выше и сюда не доходят, поэтому пустой список здесь —
  // это легитимно «нечего показывать» (например, у приватного пользователя,
  // которому RLS отдает только свои тренировки). Раньше пустой ответ не
  // затирал кэш, и приватный видел устаревший снимок общей ленты.
  await d.transaction('rw', d.feed, d.meta, async () => {
    await d.feed.clear()
    await d.feed.bulkPut(finalItems)
    await setMeta(FEED_SIG, sig, d)
    if (changed || baselineReady) await setMeta('feed_pr_ready', baselineReady ? sig : null, d)
  })
}

// Очередь реакций до запроса снимка: операция, которую push отправил и удалил,
// пока шел запрос, в серверном ответе может еще не числиться (fb_53077e01 —
// реакция пропадала до следующего опроса). Поэтому накладываем объединение
// «до» и «после» по seq: последнее намерение выигрывает, повтор идемпотентен.
export async function readReactionOps(d = db) {
  try { return await d.reaction_outbox.toArray() } catch { return [] }
}

export async function overlayReactionOps(items, opsBefore, userId, d = db) {
  if (!userId) return items
  try {
    const bySeq = new Map()
    for (const op of [...(opsBefore ?? []), ...(await d.reaction_outbox.toArray())]) bySeq.set(op.seq, op)
    if (!bySeq.size) return items
    const ops = [...bySeq.values()].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
    const me = await getCachedUser(userId)
    return applyReactionQueue(items, ops, { id: userId, name: me?.name })
  } catch { return items } // нет очереди/ростра — показываем как есть
}

// Лента из локального кэша (офлайн-доступна), свежее сверху.
export async function getCachedFeed() {
  const list = await db.feed.toArray()
  return list.sort((a, b) => workoutChronology(b, a))
}
