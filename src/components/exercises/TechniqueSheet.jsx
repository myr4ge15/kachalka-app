import Chevron from '../ui/Chevron.jsx'
import { useEffect, useRef, useState } from 'react'
import SheetDialog from '../ui/SheetDialog.jsx'
import { useScrollMore } from '../../hooks/useScrollMore.js'
import { labelOf } from '../../lib/muscles.js'
import { techniqueFrameUrl, techniqueSlugFor } from '../../lib/technique.js'

// Подсказка «Как выполнять» (v8.0.0, PLAN-exercise-technique-hints.md): лист поверх
// пикера или тренировки. Справочник грузится лениво — в стартовый бандл не входит,
// но его чанк лежит в precache, так что текст доступен и без сети. Кадры — по
// нажатию; не загрузились — блок кадров просто исчезает, текст остается.
// Лист ничего не меняет в тренировке: только читает справочник. На телефоне он во
// весь экран и закрывается свайпом вправо, как вложенный экран (v8.1.1, swipeBack).

let contentPromise = null
export function loadTechnique() {
  contentPromise ??= import('../../content/technique.js').catch((err) => {
    contentPromise = null // следующая попытка — заново (например, после появления сети)
    throw err
  })
  return contentPromise
}

export default function TechniqueSheet({ slug, name, onClose }) {
  const [state, setState] = useState({ status: 'loading' })
  const scrollRef = useRef(null)
  useEffect(() => {
    let alive = true
    loadTechnique().then(
      (mod) => alive && setState({ status: 'ready', card: mod.TECHNIQUE[slug], source: mod.EVERKINETIC }),
      () => alive && setState({ status: 'error' }),
    )
    return () => { alive = false }
  }, [slug])

  const card = state.card
  // «Ниже есть еще» (v8.2.1): рисунок занимает пол-экрана, и что лист листается,
  // было неочевидно — низ затухает, внизу кнопка «Ещё ниже».
  const { more, scrollMore, scrollToEnd } = useScrollMore(scrollRef, state.status)
  return (
    <SheetDialog title={name} onDismiss={onClose} swipeBack className="sheet--technique">
      <div ref={scrollRef} className={`sheet-scroll technique${more ? ' has-more' : ''}`}>
        {state.status === 'loading' && <p className="muted">Загружаю подсказку…</p>}
        {(state.status === 'error' || (state.status === 'ready' && !card)) && (
          <p className="muted">Не удалось открыть подсказку. Попробуй еще раз позже.</p>
        )}
        {card && (
          <>
            {card.frames.length > 0 && <TechniqueFrames frames={card.frames} name={name} />}

            <section className="technique-sec">
              <h3>Мышцы и оборудование</h3>
              <p><span className="muted">Основные:</span> {card.primary.map(labelOf).join(', ')}</p>
              {card.secondary.length > 0 && (
                <p><span className="muted">Помогают:</span> {card.secondary.map(labelOf).join(', ')}</p>
              )}
              <p><span className="muted">Нужно:</span> {card.equipment}</p>
            </section>

            <section className="technique-sec">
              <h3>Как выполнять</h3>
              <ol>{card.steps.map((s) => <li key={s}>{s}</li>)}</ol>
            </section>

            <section className="technique-sec">
              <h3>На что обратить внимание</h3>
              <ul className="technique-tips">{card.tips.map((s) => <li key={s}>{s}</li>)}</ul>
            </section>

            <section className="technique-sec">
              <h3>Частые ошибки</h3>
              <ul className="technique-mistakes">{card.mistakes.map((s) => <li key={s}>{s}</li>)}</ul>
            </section>

            <p className="technique-source muted">Подсказка справочная: рабочий вес и прогрессию она не подбирает.</p>
            {/* Атрибуция CC BY-SA — одна на все рисунки: полная — в «Быстром старте»
                («Источники рисунков») и public/technique/SOURCES.md, здесь — свернутая строка. */}
            {card.frames.length > 0 && (
              // v8.2.1: была блеклой строкой «как просто текст» — теперь плашка с иконкой,
              // источником и стрелкой; раскрывается в блок со ссылками.
              // v8.4.0: раскрыли — докручиваем до конца блока, чтобы текст был виден сразу.
              <details className="technique-credits" onToggle={(e) => { if (e.currentTarget.open) scrollToEnd() }}>

                <summary>
                  <svg className="technique-credits-ico" viewBox="0 0 24 24" width="16" height="16" fill="none"
                    stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="3" y="4" width="18" height="16" rx="3" /><circle cx="9" cy="10" r="1.6" /><path d="M21 16l-5-5-9 9" />
                  </svg>
                  <span className="technique-credits-title">Источники рисунков</span>
                  <span className="technique-credits-src">Everkinetic · CC BY-SA</span>
                  <Chevron size={18} className="technique-credits-chev" />
                </summary>
                <p className="technique-credits-body">
                  Рисунки — <a href={state.source.url} target="_blank" rel="noopener noreferrer">{state.source.author}</a>,
                  лицензия <a href={state.source.licenseUrl} target="_blank" rel="noopener noreferrer">{state.source.license}</a>.
                  Тексты подсказок написаны для kachalka-app. Подробнее — в «Быстром старте», раздел «Источники рисунков».
                </p>
              </details>
            )}
          </>
        )}
      </div>
      {more && (
        <button type="button" className="technique-more" onClick={scrollMore}>
          Еще ниже <span aria-hidden="true">↓</span>
        </button>
      )}
    </SheetDialog>
  )
}

const FRAME_MS = 1150 // поза держится чуть больше секунды; растворение — 0,5 с (index.css)

function prefersReducedMotion() {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  } catch {
    return false
  }
}

// Два кадра «по ходу движения» с одного ракурса: смена — мягким растворением
// (index.css .technique-stage), с подписью позы. При reduced-motion — оба кадра рядом,
// без смены. Пауза останавливает смену; выбор позы — тоже пауза.
function TechniqueFrames({ frames, name }) {
  const [reduced] = useState(prefersReducedMotion)
  const [idx, setIdx] = useState(0)
  const [playing, setPlaying] = useState(!reduced)
  const [failed, setFailed] = useState(false)
  const base = import.meta.env.BASE_URL ?? '/'

  useEffect(() => {
    if (!playing || reduced) return undefined
    const t = setInterval(() => setIdx((i) => (i + 1) % frames.length), FRAME_MS)
    return () => clearInterval(t)
  }, [playing, reduced, frames.length])

  if (failed) return null

  if (reduced) {
    return (
      <div className="technique-frames technique-frames--static">
        {frames.map((f) => (
          <figure key={f.file} className="technique-frame-fig">
            <div className="technique-paper">
              <img src={techniqueFrameUrl(f.file, base, f.revision)} alt={`${name}: ${f.caption}`} onError={() => setFailed(true)} />
            </div>
            <figcaption className="muted">{f.caption}</figcaption>
          </figure>
        ))}
      </div>
    )
  }

  return (
    <div className="technique-frames">
      <div className="technique-paper technique-stage">
        {frames.map((f, i) => (
          <img
            key={f.file}
            src={techniqueFrameUrl(f.file, base, f.revision)}
            alt={i === idx ? `${name}: ${f.caption}` : ''}
            aria-hidden={i === idx ? undefined : 'true'}
            className={i === idx ? 'is-on' : ''}
            onError={() => setFailed(true)}
          />
        ))}
      </div>
      <div className="technique-controls">
        <div className="seg" role="group" aria-label="Поза">
          {frames.map((f, i) => (
            <button
              key={f.file}
              type="button"
              // Пока кадры сменяются сами, подписи не мигают подсветкой; выбранная
              // поза подсвечивается только на паузе.
              className={`seg-item${!playing && i === idx ? ' on' : ''}`}
              aria-pressed={!playing && i === idx}
              onClick={() => { setPlaying(false); setIdx(i) }}
            >
              {f.caption}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="technique-play"
          aria-label={playing ? 'Остановить смену кадров' : 'Запустить смену кадров'}
          onClick={() => setPlaying((p) => !p)}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
        </button>
      </div>
    </div>
  )
}

function PauseIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" />
    </svg>
  )
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" />
    </svg>
  )
}

// Кнопка «i» рядом с названием упражнения. Отдельная кнопка, а не часть строки:
// нажатие не выбирает упражнение и не трогает тренировку.
export function ExerciseTechnique({ exercise, name = exercise?.name, className }) {
  const [open, setOpen] = useState(false)
  const slug = techniqueSlugFor(exercise)
  return <>
    <TitleWithTechnique name={name} className={className} onTechnique={slug ? () => setOpen(true) : undefined} />
    {open && slug && <TechniqueSheet slug={slug} name={name} onClose={() => setOpen(false)} />}
  </>
}

export function TitleWithTechnique({ name, onTechnique, className = 'exercise-name' }) {
  if (!onTechnique) return <span className={className}>{name}</span>
  const i = name.lastIndexOf(' ')
  const head = i > 0 ? name.slice(0, i + 1) : ''
  const last = i > 0 ? name.slice(i + 1) : name
  return (
    <span className={className}>
      {head}
      <span className="exercise-name-tail">{last}<TechniqueButton name={name} onClick={onTechnique} className="tb-after" /></span>
    </span>
  )
}

export function TechniqueButton({ name, onClick, className = '', frame }) {
  const [failed, setFailed] = useState(null)
  return (
    <button
      type="button"
      className={`technique-btn${className ? ' ' + className : ''}`}
      aria-label={`Как выполнять: ${name}`}
      title="Как выполнять"
      data-no-sort=""
      onClick={onClick}
    >
      {frame && failed !== frame.file ? (
        <img className="picker-thumb" loading="lazy" decoding="async" alt=""
          src={techniqueFrameUrl(frame.file, import.meta.env.BASE_URL, frame.revision)}
          onError={() => setFailed(frame.file)} />
      ) : <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2"
        strokeLinecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><path d="M12 7.6v.2" />
      </svg>}
    </button>
  )
}
