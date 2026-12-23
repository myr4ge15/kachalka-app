// ============================================================================
// Тип метрики упражнения (PLAN-metrics) — чистые хелперы БЕЗ Dexie/сети.
//
// metric — атрибут УПРАЖНЕНИЯ (одинаков для всех подходов и зрителей, как
// is_bench_lift), а не подхода. Говорит UI/рекордам, как трактовать подход:
//   weight — вес × повторы (как раньше); ведущая метрика — макс. фактический вес;
//   reps   — свой вес, считаем повторы (reps=повторы); weight — необязательный
//            ДОП. вес (пояс, жилет; v6.16.0), 0 — без отягощения, МИНУС — помощь
//            (гравитрон, резина; v7.2.0, до −ASSIST_MAX). При равных повторах
//            личный рекорд в приложении определяет больший weight;
//   time   — на время, считаем секунды (weight=0, reps=секунды);
//   distance — дистанция и время (v6.12.0: бег, ходьба, эллипс, велотренажер):
//            weight=КИЛОМЕТРЫ, reps=СЕКУНДЫ. Ведущий показатель (рекорд) —
//            дистанция; темп (мин:сек на км) считается, а не хранится. В тоннаж
//            такие подходы НЕ идут (км × сек — не килограммы).
//
// Подход в БД остается {weight, reps}: для reps/time weight=0, а reps несет
// повторы или секунды. Семантику задает metric (см. решение №1 в PLAN-metrics).
//
// Легаси-записи без metric читаются как undefined → трактуются как 'weight'.
// ============================================================================

import { majorOf } from './muscles.js'

const ALLOWED = ['weight', 'reps', 'time', 'distance']

// Нормализовать произвольное значение в допустимую метрику. Все неизвестное
// (undefined/null/мусор) → 'weight' (обратная совместимость).
export function normMetric(v) {
  return ALLOWED.includes(v) ? v : 'weight'
}

// Метрика упражнения по его объекту (денормализованный exercise или запись
// справочника). Дефолт 'weight'.
export function exerciseMetric(ex) {
  return normMetric(ex?.metric)
}

// «Одно число на подход» — у reps/time нет отдельного веса, ведущий показатель
// один (повторы/секунды). У weight ведущий — вес. Используется, чтобы решить,
// прятать ли в UI колонку веса и считать ли тоннаж.
export function isCountMetric(metric) {
  const m = normMetric(metric)
  return m !== 'weight' && m !== 'distance'
}

// Доп. вес у упражнений «свой вес» (v6.16.0): брусья, подтягивания с поясом.
// Колонка «±кг» в карточке, вес не обнуляется при сохранении; в тоннаж не идет.
// С v7.2.0 бывает отрицательным — помощь гравитрона/резины.
export const hasExtraWeight = (metric) => normMetric(metric) === 'reps'

// Вес снаряда у «На время» (изометрия, 23.10.2026, ответы Ильи fb_c2774110): планка с блином, удержание
// в разгибателе. Необязательный, не меньше 0; рекорд — по времени (вес — условие подхода, на время не
// умножаем, сервер new_prs_for_workout так и считает); вместо тоннажа — время под нагрузкой.
export const hasLoadWeight = (metric) => normMetric(metric) === 'time'

// У повтора и времени вес необязателен, у дистанции в этом поле километры.
export function hasWeightField(metric, exercise, sets) {
  const group = majorOf(exercise?.submuscle) ?? exercise?.muscle_group
  if (normMetric(metric) !== 'time' || group !== 'кардио') return true
  // Уже записанное отягощение остается доступно для просмотра и правки.
  return Boolean(sets?.some(set => Number(set.weight) > 0))
}

// Число для показа — с десятичной ТОЧКОЙ: 62.5 → «62.5». С аудита 16.10 до 27.10.2026 была запятая;
// владелец вернул точку (fb_92319634): так вес пишут в зале и на блинах, и так же он вводится.
// Все дробные числа экрана идут через эту функцию — разделитель меняется здесь, в одном месте.
// Ввод понимает и точку, и запятую (setLimits.toNum). Минус — как пришел (знак рисуют вызывающие).
export function fmtNum(v) {
  return String(v)
}

// Подпись доп. веса «своего веса» со знаком: 10 → '+10 кг', −20 → '−20 кг'
// (настоящий минус, не дефис), 0/мусор → ''.
export function fmtExtraWeight(v) {
  const w = Math.round((Number(v) || 0) * 100) / 100
  if (!w) return ''
  return `${w > 0 ? '+' : '−'}${fmtNum(Math.abs(w))}\u00A0кг` // неразрывный: «−17,5 кг» не рвется
}

// Вклад подхода в тоннаж (кг × повт.) — только у весовых упражнений. У
// 'distance' в weight лежат км: без этой проверки бег на 5 км × 1500 с давал
// «7,5 тонн» (v6.12.0).
export function setTonnage(metric, s) {
  if (normMetric(metric) !== 'weight') return 0
  const wt = Number(s?.weight) || 0
  const reps = Number(s?.reps) || 0
  return wt > 0 && reps > 0 ? wt * reps : 0
}

// Время под нагрузкой (изометрия): секунды подхода «На время». Объем таких упражнений — сумма секунд,
// а не вес × время (fb_c2774110). У остальных метрик — 0.
export function setTimeUnderLoad(metric, s) {
  if (normMetric(metric) !== 'time') return 0
  const sec = Number(s?.reps) || 0
  return sec > 0 ? sec : 0
}

// Ведущий показатель ПОДХОДА — то, по чему считается рекорд (лучший подход):
//   weight/distance → вес подхода (кг или км);
//   reps/time       → reps подхода (повторы или секунды).
function setLeading(metric, s) {
  if (isCountMetric(metric)) return Number(s?.reps) || 0
  return Number(s?.weight) || 0
}

// Ведущее значение упражнения за набор подходов — максимум по подходам (лучший
// единичный подход, как и для веса). Пусто/нет подходов → 0.
export function leadingValue(metric, sets) {
  return (sets ?? []).reduce((m, s) => Math.max(m, setLeading(metric, s)), 0)
}

// секунды → 'м:сс' ('1:30', '0:45', '12:05'). Отрицательное/мусор → '0:00'.
export function fmtTime(totalSec) {
  let s = Math.max(0, Math.round(Number(totalSec) || 0))
  const m = Math.floor(s / 60)
  s = s % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

// 'м:сс', 'ч:мм:сс' или число секунд → секунды. '1:30' → 90, '1:30:00' → 5400,
// '90' → 90, мусор → 0. Три части — часы: раньше '1:30:00' молча давало 90.
export function parseTime(v) {
  if (typeof v === 'number') return Math.max(0, Math.round(v))
  const str = String(v ?? '').trim()
  if (!str) return 0
  if (str.includes(':')) {
    const parts = str.split(':').map((p) => Number(p) || 0)
    const [h, m, s] = parts.length >= 3 ? parts : [0, parts[0], parts[1] ?? 0]
    return Math.max(0, Math.round(h * 3600 + m * 60 + s))
  }
  return Math.max(0, Math.round(Number(str) || 0))
}

// Километры для подписи: до 2 знаков без хвостовых нулей ('5', '5.5', '10.25').
export function fmtKm(v) {
  const n = Math.round((Number(v) || 0) * 100) / 100
  return fmtNum(n)
}

// Темп, секунды на км. Нужны дистанция > 0 и время > 0, иначе null.
export function paceSecPerKm(km, sec) {
  const d = Number(km) || 0
  const t = Number(sec) || 0
  if (d <= 0 || t <= 0) return null
  return t / d
}

// '5:12 мин/км' (v6.14.2: было «/км» — одинокая косая читалась как сбой). null/мусор → ''.
export function fmtPace(secPerKm) {
  if (!Number.isFinite(secPerKm) || secPerKm <= 0) return ''
  return `${fmtTime(secPerKm)} мин/км`
}

// Минимальная дистанция для «лучшего темпа»: 200 м рывком не должны давать рекорд.
export const PACE_MIN_KM = 1

// Лучший (минимальный) темп среди подходов от PACE_MIN_KM. Нет таких → null.
export function bestPace(sets) {
  let best = null
  for (const s of sets ?? []) {
    if ((Number(s?.weight) || 0) < PACE_MIN_KM) continue
    const p = paceSecPerKm(s?.weight, s?.reps)
    if (p != null && (best == null || p < best)) best = p
  }
  return best
}

export function fmtRecordValue(metric, value, load) {
  if (metric !== 'reps' || load == null) return fmtMetricValue(metric, value)
  const label = load === 0 ? 'свой вес' : (load > 0 ? '+' : '−') + fmtNum(Math.abs(load)) + ' кг'
  return `${value} повт. · ${label}`
}

// Форматирование ведущего значения для UI по метрике:
//   weight → '80 кг'; reps → '12'; time → '1:30'; distance → '5 км'.
export function fmtMetricValue(metric, v) {
  const m = normMetric(metric)
  if (m === 'distance') return `${fmtKm(v)} км`
  if (m === 'time') return fmtTime(v)
  if (m === 'reps') return String(Number(v) || 0)
  return `${fmtNum(Number(v) || 0)} кг`
}

// Целевой план упражнения в ШАБЛОНЕ — «подходы × повторы (× вес)». В отличие от
// fmtSet (один фактический подход) описывает план: сколько подходов и по сколько.
//   weight → '3×10' или '3×10×60 кг' (если задан вес);
//   reps   → '3×10';
//   time   → '3×1:30' (повторы трактуются как секунды на подход);
//   distance → '5 км · 25:00' (× подходов, если их больше одного; без км — только время).
// Нет подходов (sets=0) → '' (упражнение без заданного плана).
export function fmtTemplateTarget(metric, t) {
  if (Array.isArray(t?.set_plan)) return t.set_plan.map((s) => fmtSet(t.metric ?? metric, s)).join(' · ')
  const sets = Math.max(0, Math.round(Number(t?.sets) || 0))
  if (!sets) return ''
  const reps = Math.max(0, Math.round(Number(t?.reps) || 0))
  const weight = Number(t?.weight) || 0
  const m = normMetric(metric)
  if (m === 'distance') {
    const one = fmtSet('distance', { weight, reps })
    return sets > 1 ? `${sets}×${one}` : one
  }
  const per = m === 'time' ? fmtTime(reps) : String(reps)
  let s = `${sets}×${per}`
  if (m === 'weight' && weight > 0) s += `×${fmtNum(weight)} кг`
  return s
}

// Состав шаблона в списке «Шаблоны» (v1.4.4 э2, fb_966c7e2b): число подходов и «таблетки».
// Одинаковые подходы — одна таблетка (число подходов и так рядом), разные — по таблетке на
// подход: строка «60×10 · 70×8 · 80×6» в узкой правой половине читалась с трудом.
export function templateSetChips(metric, t) {
  const m = t?.metric ?? metric
  let sets
  if (Array.isArray(t?.set_plan)) sets = t.set_plan
  else {
    const n = Math.max(0, Math.round(Number(t?.sets) || 0))
    const reps = Math.max(0, Math.round(Number(t?.reps) || 0))
    const weight = normMetric(m) === 'weight' || normMetric(m) === 'distance' ? Number(t?.weight) || 0 : 0
    sets = Array.from({ length: Math.min(n, 1000) }, () => ({ weight, reps }))
  }
  const chips = sets.map((s) => fmtSet(m, s))
  const same = chips.length > 1 && chips.every((c) => c === chips[0])
  return { count: sets.length, chips: same ? [chips[0]] : chips }
}

// Короткая запись ОДНОГО подхода для списков (история/лента/прогресс):
//   weight → '80×8' (или просто '8', если веса нет);
//   reps   → '12', '+10×8' (доп. вес, v6.16.0) или '−20×8' (помощь, v7.2.0) —
//            та же форма «вес×повт.», что у весовых, знак отличает «свой вес»
//            (v7.5.2; раньше '+10 кг × 8' и колонки setColumns); time → '1:30';
//   distance → '5 км · 25:00' (старые записи бега без км — только время).
export function fmtSet(metric, s) {
  const reps = Number(s?.reps) || 0
  const weight = Number(s?.weight) || 0
  const m = normMetric(metric)
  if (m === 'weight' && s?.load_input) {
    const { unit, value } = s.load_input
    if (unit === 'block') return `Номер блока ${fmtNum(value)} × ${reps}`
    if (unit === 'lb') return `${fmtNum(value)} lb × ${reps}`
  }
  if (m === 'distance') {
    if (weight > 0 && reps > 0) return `${fmtKm(weight)} км · ${fmtTime(reps)}`
    return weight > 0 ? `${fmtKm(weight)} км` : fmtTime(reps)
  }
  if (m === 'time') return weight > 0 ? `${fmtNum(weight)} кг · ${fmtTime(reps)}` : fmtTime(reps)
  if (m === 'reps') {
    const w = Math.round(weight * 100) / 100
    return w ? `${w > 0 ? '+' : '−'}${fmtNum(Math.abs(w))}×${reps}` : String(reps)
  }
  return weight > 0 ? `${fmtNum(weight)}×${reps}` : String(reps)
}

// Подходы упражнения одной строкой для списков (Лента, История, Прогресс, панель
// автопрогрессии): fmtSet каждого подхода через sep. «Свой вес» с доп. весом/помощью —
// тоже строкой ('+15×12, −17.5×10'): колонки «повторы над весом» (setColumns,
// v7.2.3) ломали ровную таблицу карточек и убраны в v7.5.2. Пусто → ''.
export function fmtSetList(metric, sets, sep = ', ') {
  return (sets ?? []).map((s) => fmtSet(metric, s)).join(sep)
}
