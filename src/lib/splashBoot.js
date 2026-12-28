// ============================================================================
// Сплэш холодного старта (#splash в index.html) и блок «Обновляем до v…» на нем.
// Вынесено из main.jsx (покрытие тестами 19.10.2026): склейку сплэша с обновлением
// при запуске раньше не проверял ни один тест. DOM и таймеры приходят параметрами,
// тест — splashBoot.test.js (jsdom).
//
// Сплэш убираем, когда App сообщил о готовности (восстановил сессию или показал
// вход, см. markAppReady), но не раньше, чем доиграет анимация (lib/splash.js), и
// не позже страховочного потолка. Сначала гасим прозрачностью (.splash--out),
// затем удаляем узел.
//
// Обновление при запуске (v6.13.0, lib/launchUpdate.js): пока на сервере новая
// версия качается и применяется, сплэш держим — человек попадает сразу в новую
// версию. Сплэш уходит, когда И приложение готово, И проверка обновления
// закончилась (у нее свой потолок ожидания); страховочный потолок отсчитывается
// от конца проверки.
// ============================================================================
import { splashDelay, SPLASH_FADE_MS, SPLASH_MAX_MS } from './splash.js'
import { APPLY_TIMEOUT_MS, BAR_DONE_MAX_MS, MAX_WAIT_MS } from './launchUpdate.js'

// Не раньше конца самого долгого обновления: снятый сплэш и последующая перезагрузка — посреди работы.
// Последняя страховка от начала: что бы ни случилось с проверкой, сплэш не вечный.
export const SPLASH_HARD_MS = SPLASH_MAX_MS + MAX_WAIT_MS + APPLY_TIMEOUT_MS + BAR_DONE_MAX_MS

// splash — узел #splash; runUpdate(ui) → Promise<'skip'|'none'|'retried'|'fallback'|'applied'>.
export function startSplash({
  splash,
  doc = splash?.ownerDocument,
  reduce = false,
  installedVersion = false,
  onReady,
  runUpdate,
  now = () => performance.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
}) {
  if (!splash) return
  let gone = false
  let appReady = false
  let updateDone = false
  const hide = () => {
    if (gone) return
    gone = true
    splash.classList.add('splash--out')
    setTimer(() => splash.remove(), reduce ? 0 : SPLASH_FADE_MS)
  }
  // После обновления штанга уже собрана (.splash-resume, accent-boot.js) — ждать конца сборки незачем.
  const resumed = doc?.documentElement?.classList.contains('splash-resume')
  if (resumed && !installedVersion) doc.documentElement.classList.remove('splash-resume')
  const maybeHide = () => { if (appReady && updateDone) setTimer(hide, splashDelay(now(), reduce || resumed)) }
  onReady(() => { appReady = true; maybeHide() })
  let check
  const ui = splashUpdateUi(doc, splash, { reduce, setTimer })
  try {
    check = Promise.resolve(resumed && installedVersion ? ui.complete?.() : runUpdate(ui))
  } catch { check = Promise.resolve('skip') }
  check
    .catch(() => 'skip')
    .then((result) => {
      if (result === 'applied') return // страница перезагружается
      updateDone = true
      maybeHide()
      setTimer(hide, SPLASH_MAX_MS)
    })
  setTimer(hide, SPLASH_HARD_MS)
}

// Блок «Обновляем до v…» на сплэше (разметка — index.html #splash-upd).
// Полоска догоняет загрузку плавно (20.10.2026, fb_afd6d919): файлы приходят пачками, и переход CSS
// к каждой новой точке шел рывками. Каждый кадр показанное значение подтягивается к цели: быстро, когда
// отстает сильно, и не медленнее BAR_MIN_SPEED (%/с), чтобы не замирать у самой цели. Цель не обгоняет.
// fb_d4103a75 (23.10.2026): все равно «рвано» — полоска догоняла каждый файл за доли секунды и стояла
// до следующего. Когда темп загрузки известен (pace, %/с — средний с первого файла), полоска идет ровно
// чуть медленнее него и ускоряется, только если отстала больше чем на BAR_LAG_OK.
export const BAR_RATE = 4 // доля отставания в секунду
export const BAR_MIN_SPEED = 15
export const BAR_PACE_SHARE = 0.9
export const BAR_LAG_OK = 8
export function barStep(shown, target, dtMs, pace = 0) {
  if (!(target > shown)) return target
  const dt = Math.max(0, Math.min(dtMs, 100)) / 1000
  const lag = target - shown
  const speed = pace > 0
    ? Math.max(pace * BAR_PACE_SHARE, (lag - BAR_LAG_OK) * BAR_RATE)
    : Math.max(lag * BAR_RATE, BAR_MIN_SPEED)
  return Math.min(target, shown + speed * dt)
}

// Длительность прорисовки галочки и время, чтобы прочесть «Готово».
export const CHECK_MS = 500
const READY_HOLD_MS = 800
export const INSTALL_HOLD_MS = 500

// Штангу опускаем из той точки, где застал конец установки, а не обрываем жим: иначе после перезагрузки знак
// прыгнул бы на место. Тень уходит вместе с ней — на сплэше без обновления ее нет.
export function settlePress(root) {
  const view = root.ownerDocument?.defaultView
  if (!view?.getComputedStyle) return
  const logo = root.querySelector('.splash-logo')
  const shadow = root.querySelector('.splash-shadow')
  const frozen = [logo, shadow].filter(Boolean).map((el) => {
    const st = view.getComputedStyle(el)
    return [el, st.transform, st.opacity]
  })
  root.classList.remove('splash--updating')
  for (const [el, transform, opacity] of frozen) {
    el.style.transform = transform
    el.style.opacity = opacity
  }
  logo?.getBoundingClientRect() // зафиксировать начальную точку перехода
  for (const [el] of frozen) {
    el.style.transition = `transform ${INSTALL_HOLD_MS}ms ease-in-out, opacity ${INSTALL_HOLD_MS}ms ease-in-out`
    el.style.transform = 'none'
  }
  if (shadow) shadow.style.opacity = '0'
  if (logo) logo.style.opacity = '1'
}

// reduce — «уменьшить движение»: полоска сразу на месте. raf — кадры, now — часы (тест подставляет свои).
export function splashUpdateUi(doc, root, {
  reduce = false, raf, now = () => performance.now(), setTimer = (fn, ms) => setTimeout(fn, ms),
} = {}) {
  const box = doc?.getElementById('splash-upd')
  const title = doc?.getElementById('splash-upd-title')
  const bar = doc?.getElementById('splash-upd-bar')
  const fill = doc?.getElementById('splash-upd-fill')
  const cap = doc?.getElementById('splash-upd-cap')
  const value = doc?.getElementById('splash-upd-value')
  if (!box || !title || !bar || !fill || !cap || !value) return {}
  const frame = raf ?? doc.defaultView?.requestAnimationFrame?.bind(doc.defaultView)
  let shown = 0
  let target = 0
  let ticking = false
  let last = 0
  let pace = 0 // %/с — средний темп с первого файла (см. barStep)
  let finishSpeed = 0
  let first = null
  let onFull = null // ждет installing(): полоска на 100%
  const ring = bar.querySelector('.splash-upd-ring')
  let align = null
  const stopSpinner = () => {
    if (!bar.classList.contains('splash-upd-bar--busy')) return
    const spin = !reduce && frame && ring?.getAnimations?.().find(a => a.animationName === 'splash-ring-spin')
    const phase = spin?.effect?.getComputedTiming().progress
    if (Number.isFinite(phase)) {
      // Фаза CSS задает хвост дуги. Ее передний край идет по часовой стрелке
      // до ближайших 12 часов, хвост догоняет его в той же точке.
      const arc = 1 - parseFloat(doc.defaultView.getComputedStyle(fill).strokeDashoffset) / 100
      const end = Math.ceil(phase + arc)
      const duration = 120 + 260 * (end - phase - arc)
      const start = now()
      align = t => {
        const u = Math.max(0, Math.min(1, (t - start) / duration))
        const remaining = (1 - u) ** 2 * (1 + u)
        ring.style.transform = u === 1 ? '' : `rotate(${end - (end - phase) * remaining}turn)`
        fill.style.strokeDashoffset = String(100 * (1 - arc * remaining))
        return u === 1
      }
      align(start)
    }
    bar.classList.remove('splash-upd-bar--busy')
  }
  const paint = () => {
    fill.style.strokeDashoffset = String(100 - shown)
    value.textContent = Math.floor(shown) + '%'
    if (onFull && shown >= 100) {
      const done = onFull
      onFull = null
      cap.textContent = 'Устанавливаем…'
      settlePress(root)
      setTimer(done, INSTALL_HOLD_MS)
    }
  }
  const tick = (t) => {
    if (align) {
      if (align(t)) {
        align = null
        paint()
      }
      frame(tick)
      return
    }
    const dt = last ? t - last : 16
    shown = finishSpeed
      ? Math.min(100, shown + finishSpeed * Math.min(dt, 100) / 1000)
      : barStep(shown, target, dt, pace)
    last = t
    paint()
    if (shown < target) frame(tick)
    else { ticking = false; last = 0 }
  }
  const moveTo = (pct) => {
    // На последнем участке держим ровный темп. Две секунды оставляют
    // время на показ 100% до страховочного таймера смены версии.
    if (pct === 100 && !finishSpeed) {
      finishSpeed = Math.max((100 - shown) / 2, Math.min(pace * BAR_PACE_SHARE || 10, 15))
    }
    target = Math.max(target, pct)
    if (reduce || !frame) { shown = target; paint(); return }
    if (!ticking) { ticking = true; frame(tick) }
  }
  return {
    start(version) {
      root.removeAttribute('aria-hidden') // статус должен услышать и скринридер
      // Штанга прыгает, пока качаем (v1.4.3, index.css .splash--updating) — но только после сборки.
      root.style.setProperty('--splash-loop-delay', `${splashDelay(now(), reduce)}ms`)
      root.classList.add('splash--updating')
      bar.setAttribute('aria-label', `Загрузка обновления v${version}`)
      value.textContent = ''
      cap.textContent = 'Загружаем обновление'
      bar.classList.add('splash-upd-bar--busy')
      box.hidden = false
    },
    progress(p) {
      if (!p || (!first && p.pct === 0)) return
      stopSpinner()
      const t = now()
      if (!first) {
        first = { t, pct: p.pct }
        if (!align && !onFull) {
          shown = target = p.pct
          paint()
        }
      } else if (p.pct < 100 && t - first.t >= 500 && p.pct > first.pct) pace = ((p.pct - first.pct) / (t - first.t)) * 1000
      moveTo(p.pct)
      bar.setAttribute('aria-valuenow', String(target))
    },
    installing() {
      stopSpinner()
      bar.setAttribute('aria-valuenow', '100')
      return new Promise((resolve) => {
        onFull = resolve
        moveTo(100)
      })
    },
    async complete() {
      root.removeAttribute('aria-hidden')
      box.hidden = false
      bar.setAttribute('aria-valuenow', '100')
      shown = 100
      paint()
      cap.textContent = 'Устанавливаем…'
      const check = bar.querySelector('.splash-upd-check')
      const fade = { opacity: [1, 0] }
      if (check.animate && !reduce) {
        ring.animate(fade, { duration: CHECK_MS, fill: 'forwards' })
        value.animate(fade, { duration: CHECK_MS * .26, fill: 'forwards' })
        const drawing = check.animate([{ strokeDashoffset: '100', opacity: 0 }, { strokeDashoffset: '0', opacity: 1 }],
          { duration: CHECK_MS * .82, delay: CHECK_MS * .18, easing: 'ease-in-out', fill: 'both' })
        await drawing.finished
      } else {
        ring.style.opacity = value.style.opacity = '0'
        check.style.strokeDashoffset = '0'
      }
      cap.textContent = 'Готово'
      await new Promise((resolve) => setTimer(resolve, READY_HOLD_MS))
    },
    fallback() {
      box.classList.add('splash-upd--note')
      title.hidden = false
      title.textContent = 'Связь слабая'
      cap.textContent = 'Открываем текущую версию — обновление докачается само.'
    },
  }
}
