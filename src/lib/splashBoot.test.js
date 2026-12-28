// @vitest-environment jsdom
// Сплэш холодного старта и блок «Обновляем до v…» (lib/splashBoot.js, вынесено из main.jsx).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { barStep, splashUpdateUi, startSplash, BAR_MIN_SPEED, BAR_PACE_SHARE, BAR_LAG_OK, CHECK_MS, INSTALL_HOLD_MS, SPLASH_HARD_MS } from './splashBoot.js'
import { SPLASH_FADE_MS, SPLASH_MAX_MS } from './splash.js'

// Та же разметка, что в index.html.
const index = new DOMParser().parseFromString(readFileSync(resolve(process.cwd(), 'index.html'), 'utf8'), 'text/html')
const MARKUP = index.getElementById('splash').outerHTML

const $ = (id) => document.getElementById(id)

// Ручные таймеры: [{ fn, ms }], запускаем явно.
function timers() {
  const list = []
  return {
    list,
    setTimer: (fn, ms) => { list.push({ fn, ms }) },
    run(ms) { for (const t of list.splice(0).filter((x) => x.ms === ms)) t.fn() },
    runAll() { let guard = 0; while (list.length && guard++ < 50) list.shift().fn() },
  }
}
const flush = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => { document.body.innerHTML = MARKUP })

describe('splashUpdateUi', () => {
  it('неизвестный объём загрузки: кольцо без процентов, версия в доступном имени', () => {
    const ui = splashUpdateUi(document, $('splash'))
    ui.start('1.2.0')
    expect($('splash-upd').hidden).toBe(false)
    expect($('splash').hasAttribute('aria-hidden')).toBe(false)
    expect($('splash-upd-bar').getAttribute('aria-label')).toContain('v1.2.0')
    expect($('splash-upd-cap').textContent).toBe('Загружаем обновление')
    expect($('splash-upd-bar').classList.contains('splash-upd-bar--busy')).toBe(true)
  })

  it('start — штанга прыгает, но только после сборки (задержка от начала загрузки)', () => {
    const ui = splashUpdateUi(document, $('splash'), { now: () => 400 })
    ui.start('1.2.0')
    expect($('splash').classList.contains('splash--updating')).toBe(true)
    expect($('splash').style.getPropertyValue('--splash-loop-delay')).toBe('850ms')
    document.body.innerHTML = MARKUP
    splashUpdateUi(document, $('splash'), { now: () => 400, reduce: true }).start('1.2.0')
    expect($('splash').style.getPropertyValue('--splash-loop-delay')).toBe('0ms')
  })

  it('progress — процент в центре кольца, пустой прогресс ничего не меняет', () => {
    const ui = splashUpdateUi(document, $('splash'), { reduce: true })
    ui.start('1.2.0')
    ui.progress(null)
    expect($('splash-upd-cap').textContent).toBe('Загружаем обновление')
    ui.progress({ done: 3, total: 10, pct: 30 })
    expect($('splash-upd-bar').classList.contains('splash-upd-bar--busy')).toBe(false)
    expect($('splash-upd-fill').style.strokeDashoffset).toBe('70')
    expect($('splash-upd-bar').getAttribute('aria-valuenow')).toBe('30')
    expect($('splash-upd-value').textContent).toBe('30%')
  })

  it.each([0, 0.25, 0.75, 0.76, 0.85])('дуга из фазы %s доезжает до верха до показа процентов', phase => {
    const frames = []
    const ui = splashUpdateUi(document, $('splash'), { now: () => 0, raf: fn => frames.push(fn) })
    const ring = document.querySelector('.splash-upd-ring')
    ring.getAnimations = () => [{ animationName: 'splash-ring-spin', effect: { getComputedTiming: () => ({ progress: phase }) } }]
    const fill = $('splash-upd-fill')
    const value = $('splash-upd-value')
    fill.style.strokeDashoffset = '76'
    ui.start('1.2.0')
    ui.progress({ pct: 3 })
    const head = () => parseFloat(ring.style.transform.slice(7)) + 1 - Number(fill.style.strokeDashoffset) / 100
    expect(head()).toBeCloseTo(phase + 0.24)
    frames.shift()(60)
    expect(head()).toBeGreaterThanOrEqual(phase + 0.24 - 1e-6)
    expect(head()).toBeLessThanOrEqual(Math.ceil(phase + 0.24) + 1e-6)
    expect(Number(fill.style.strokeDashoffset)).toBeGreaterThan(76)
    ui.progress({ pct: 45 })
    expect(value.textContent).toBe('')
    expect(frames).toHaveLength(1)
    frames.shift()(400)
    expect(ring.style.transform).toBe('')
    expect(value.textContent).toBe('0%')
    frames.shift()(416)
    expect(Number(fill.style.strokeDashoffset)).toBeLessThan(100)
    for (let t = 432; frames.length && t < 3000; t += 16) frames.shift()(t)
    expect(value.textContent).toBe('45%')
  })

  it('быстрая установка без промежуточных процентов тоже ждет довода до 12 часов', async () => {
    const frames = []
    const tm = timers()
    const ui = splashUpdateUi(document, $('splash'), { now: () => 0, raf: fn => frames.push(fn), setTimer: tm.setTimer })
    const ring = document.querySelector('.splash-upd-ring')
    ring.getAnimations = () => [{ animationName: 'splash-ring-spin', effect: { getComputedTiming: () => ({ progress: 0.77 }) } }]
    $('splash-upd-fill').style.strokeDashoffset = '76'
    ui.start('1.2.0')
    const done = ui.installing()
    frames.shift()(300)
    expect($('splash-upd-value').textContent).toBe('')
    for (let t = 316; frames.length && t < 2500; t += 16) frames.shift()(t)
    expect($('splash-upd-value').textContent).toBe('100%')
    tm.run(INSTALL_HOLD_MS)
    await done
  })

  it('полоска догоняет загрузку по кадрам, не обгоняет и не откатывается (fb_afd6d919)', () => {
    const frames = []
    let t = 0
    const raf = (fn) => frames.push(fn)
    const run = (n) => { for (let i = 0; i < n && frames.length; i++) frames.shift()((t += 16)) }
    const w = () => (100 - Number($('splash-upd-fill').style.strokeDashoffset))
    const ui = splashUpdateUi(document, $('splash'), { raf })
    ui.start('1.2.0')
    ui.progress({ done: 4, total: 10, pct: 40 })
    expect(w()).toBe(40)
    ui.progress({ done: 5, total: 10, pct: 50 })
    expect($('splash-upd-bar').getAttribute('aria-valuenow')).toBe('50')
    run(1)
    expect(w()).toBeGreaterThan(40)
    expect(w()).toBeLessThan(50)
    run(300)
    expect(w()).toBe(50)
    expect(frames).toHaveLength(0) // дошла — кадры не крутит
    ui.progress({ done: 3, total: 10, pct: 30 }) // запоздавшее событие не откатывает
    expect(w()).toBe(50)
    ui.installing()
    run(300)
    expect(w()).toBe(100)
  })

  it('installing — обещание «на 100% и постояла»: не раньше, чем полоска дошла, и после паузы', async () => {
    const frames = []
    let t = 0
    const raf = (fn) => frames.push(fn)
    const run = (n) => { for (let i = 0; i < n && frames.length; i++) frames.shift()((t += 16)) }
    const tm = timers()
    let clock = 0
    const ui = splashUpdateUi(document, $('splash'), { raf, setTimer: tm.setTimer, now: () => clock })
    ui.start('1.2.0')
    ui.progress({ done: 1, total: 10, pct: 10 })
    clock = 10000 // медленная сеть: темп 0,5 %/с — хвост все равно не тянется секундами
    ui.progress({ done: 6, total: 10, pct: 60 })
    run(300)
    let done = false
    ui.installing().then(() => { done = true })
    run(1)
    expect((100 - Number($('splash-upd-fill').style.strokeDashoffset))).toBeLessThan(100)
    expect(tm.list).toHaveLength(0) // не дошла — паузу не ставим
    expect($('splash-upd-value').textContent).not.toBe('100%')
    run(130)
    expect($('splash-upd-value').textContent).toBe('100%')
    expect($('splash-upd-cap').textContent).toBe('Устанавливаем…')
    tm.run(INSTALL_HOLD_MS)
    await flush()
    expect(done).toBe(true)
  })

  it.each([['медленная', 10000], ['быстрая', 500]])('ровный финиш с 85%: %s загрузка', (_, elapsed) => {
    const frames = []
    let clock = 0
    const ui = splashUpdateUi(document, $('splash'), { raf: fn => frames.push(fn), now: () => clock })
    ui.progress({ pct: 80 })
    clock = elapsed
    ui.progress({ pct: 85 })
    let t = 0
    const advance = count => {
      for (let i = 0; i < count && frames.length; i++) frames.shift()(t += 16)
    }
    advance(1000)
    const shown = () => 100 - Number($('splash-upd-fill').style.strokeDashoffset)
    expect(shown()).toBe(85)
    ui.progress({ pct: 100 })
    advance(25)
    const first = shown() - 85
    ui.installing()
    advance(25)
    expect(first).toBeLessThan(5)
    expect(shown() - 85).toBeCloseTo(2 * first)
    advance(80)
    expect(shown()).toBe(100)
  })

  it('barStep: быстро при большом отставании, не медленнее минимума у цели, без обгона', () => {
    expect(barStep(0, 100, 100)).toBeCloseTo(40)
    expect(barStep(99.9, 100, 16)).toBe(100)
    expect(barStep(90, 91, 16)).toBeCloseTo(90 + BAR_MIN_SPEED * 0.016)
    expect(barStep(50, 40, 16)).toBe(40)
    expect(barStep(0, 100, 5000)).toBeCloseTo(40) // долгий кадр (вкладка спала) — без прыжка
  })

  // fb_d4103a75: при известном темпе полоска идет ровно, а не «догнала — стоит».
  it('barStep с темпом: чуть медленнее загрузки, ускоряется только при большом отставании', () => {
    expect(barStep(50, 52, 100, 3)).toBeCloseTo(50 + 3 * BAR_PACE_SHARE * 0.1)
    expect(barStep(50, 70, 100, 3)).toBeCloseTo(50 + (20 - BAR_LAG_OK) * 4 * 0.1)
    expect(barStep(50, 50, 100, 3)).toBe(50)
  })

  it('темп загрузки (fb_d4103a75): после второго файла полоска идет ровно, а не скачком к цели', () => {
    const frames = []
    const raf = (fn) => frames.push(fn)
    let t = 0
    let clock = 0
    const run = (n) => { for (let i = 0; i < n && frames.length; i++) frames.shift()((t += 16)) }
    const w = () => (100 - Number($('splash-upd-fill').style.strokeDashoffset))
    const ui = splashUpdateUi(document, $('splash'), { raf, now: () => clock })
    ui.start('1.2.0')
    ui.progress({ done: 1, total: 10, pct: 10 })
    run(300)
    clock = 2000 // 10 % за 2 с → темп 5 %/с
    ui.progress({ done: 2, total: 10, pct: 20 })
    const from = w()
    run(62) // ~1 с
    expect(w() - from).toBeGreaterThan(3)
    expect(w() - from).toBeLessThan(6) // не догнала 20 % рывком — идет темпом загрузки
  })

  it('installing — «100%» и «Устанавливаем…»; fallback — «Связь слабая»', () => {
    const tm = timers()
    const ui = splashUpdateUi(document, $('splash'), { reduce: true, setTimer: tm.setTimer })
    ui.start('1.2.0')
    ui.installing()
    expect($('splash-upd-value').textContent).toBe('100%')
    expect($('splash-upd-cap').textContent).toBe('Устанавливаем…')
    ui.fallback()
    expect($('splash-upd').classList.contains('splash-upd--note')).toBe(true)
    expect($('splash-upd-title').textContent).toBe('Связь слабая')
    expect($('splash-upd-cap').textContent).toMatch(/Открываем текущую версию/)
  })

  it('кольцо гаснет за 500 мс, «Готово» появляется после последнего штриха', async () => {
    const tm = timers()
    const box = $('splash-upd')
    const ring = box.querySelector('.splash-upd-ring')
    const check = box.querySelector('.splash-upd-check')
    let drawn
    const finished = new Promise((resolve) => { drawn = resolve })
    const timing = []
    for (const el of [ring, $('splash-upd-value'), check]) {
      el.animate = (_frames, options) => { timing.push(options); return { finished } }
    }
    const done = splashUpdateUi(document, $('splash'), { setTimer: tm.setTimer }).complete()
    expect(box.hidden).toBe(false)
    expect(timing[0].duration).toBe(500)
    expect(timing[2].delay + timing[2].duration).toBe(CHECK_MS)
    expect($('splash-upd-cap').textContent).toBe('Устанавливаем…')
    drawn()
    await flush()
    expect($('splash-upd-cap').textContent).toBe('Готово')
    tm.runAll()
    await done
  })

  it('старый index.html без блока — пустой ui, ничего не падает', () => {
    document.body.innerHTML = '<div id="splash"></div>'
    expect(splashUpdateUi(document, $('splash'))).toEqual({})
  })
})

describe('startSplash', () => {
  function boot({ result = 'none', reduce = false, elapsed = 5000 } = {}) {
    const t = timers()
    let ready = null
    let resolveUpdate
    const update = new Promise((r) => { resolveUpdate = r })
    const seenUi = []
    startSplash({
      splash: $('splash'),
      reduce,
      onReady: (fn) => { ready = fn },
      runUpdate: (ui) => { seenUi.push(ui); return update },
      now: () => elapsed,
      setTimer: t.setTimer,
    })
    return { t, ready: () => ready(), finishUpdate: (r = result) => resolveUpdate(r), seenUi }
  }

  it('уходит, только когда И приложение готово, И проверка обновления закончилась', async () => {
    const b = boot()
    expect(b.seenUi[0]).toHaveProperty('start') // ui сплэша передан в проверку обновления
    b.ready()
    expect(b.t.list.map((x) => x.ms)).toEqual([SPLASH_HARD_MS]) // готово, но обновление идет — держим
    b.finishUpdate('none')
    await flush()
    // анимация уже доиграла (elapsed > минимума) — снимаем сразу; плюс потолок от конца проверки
    expect(b.t.list.map((x) => x.ms).sort((a, z) => a - z)).toEqual([0, SPLASH_MAX_MS, SPLASH_HARD_MS])
    b.t.run(0)
    expect($('splash').classList.contains('splash--out')).toBe(true)
    b.t.run(SPLASH_FADE_MS)
    expect($('splash')).toBeNull()
  })

  it('проверка закончилась раньше готовности — ждем App', async () => {
    const b = boot()
    b.finishUpdate('fallback')
    await flush()
    expect(b.t.list.some((x) => x.ms === 0)).toBe(false)
    b.ready()
    b.t.run(0)
    expect($('splash').classList.contains('splash--out')).toBe(true)
  })

  it('applied — страница перезагружается, сплэш не снимаем (кроме страховки)', async () => {
    const b = boot()
    b.ready()
    b.finishUpdate('applied')
    await flush()
    expect(b.t.list.map((x) => x.ms)).toEqual([SPLASH_HARD_MS])
    expect($('splash').classList.contains('splash--out')).toBe(false)
  })

  it('проверка упала — как «нечего обновлять», сплэш уходит', async () => {
    const t = timers()
    startSplash({
      splash: $('splash'),
      onReady: (fn) => fn(),
      runUpdate: () => { throw new Error('boom') },
      now: () => 5000,
      setTimer: t.setTimer,
    })
    await flush()
    t.run(0)
    expect($('splash').classList.contains('splash--out')).toBe(true)
  })

  it('«уменьшить движение» — без ожидания анимации и без затухания; повторное снятие не дублирует', async () => {
    const b = boot({ reduce: true, elapsed: 0 })
    b.ready()
    b.finishUpdate('none')
    await flush()
    b.t.run(0) // splashDelay при reduce = 0 → hide → удаление тоже через 0
    expect($('splash').classList.contains('splash--out')).toBe(true)
    b.t.runAll() // потолки тоже срабатывают — второй раз hide ничего не делает
    expect($('splash')).toBeNull()
  })

  it('страница без #splash — ничего не делаем', () => {
    document.body.innerHTML = ''
    const t = timers()
    startSplash({ splash: null, onReady: () => {}, runUpdate: () => 'none', setTimer: t.setTimer })
    expect(t.list).toEqual([])
  })
})

describe('сплэш после обновления', () => {
  const boot = readFileSync(resolve(process.cwd(), 'public/accent-boot.js'), 'utf8')
  afterEach(() => { document.documentElement.classList.remove('splash-resume'); sessionStorage.clear() })

  it('метка перезагрузки: штанга собрана до первого кадра, метка одноразовая', () => {
    sessionStorage.setItem('gym_app_splash_resume', '1')
    new Function(boot)()
    expect(document.documentElement.classList.contains('splash-resume')).toBe(true)
    expect(sessionStorage.getItem('gym_app_splash_resume')).toBeNull()
  })

  it.each([true, false])('успех при перезапуске только для установленной сборки: %s', (installedVersion) => {
    document.documentElement.classList.add('splash-resume')
    let checked = false
    startSplash({ splash: $('splash'), installedVersion, onReady() {}, setTimer() {},
      runUpdate() { checked = true; return 'retried' },
    })
    expect(checked).toBe(!installedVersion)
    expect($('splash-upd').hidden).toBe(!installedVersion)
    if (installedVersion) expect($('splash-upd-cap').textContent).toBe('Готово')
  })

  it('обычный запуск: сборка на месте', () => {
    new Function(boot)()
    expect(document.documentElement.classList.contains('splash-resume')).toBe(false)
  })

  it('«Устанавливаем…»: штанга опускается из текущей точки, тень уходит', () => {
    const list = []
    const root = document.getElementById('splash')
    const ui = splashUpdateUi(document, root, { reduce: true, setTimer: (fn, ms) => list.push({ fn, ms }) })
    ui.start('1.0.0')
    expect(root.classList.contains('splash--updating')).toBe(true)
    ui.installing()
    expect(root.classList.contains('splash--updating')).toBe(false)
    const logo = root.querySelector('.splash-logo')
    expect(logo.style.transform).toBe('none')
    expect(logo.style.transition).toContain(`${INSTALL_HOLD_MS}ms`)
    expect(root.querySelector('.splash-shadow').style.opacity).toBe('0')
    expect(list.map((x) => x.ms)).toEqual([INSTALL_HOLD_MS])
  })
})
