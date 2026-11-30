import { useState } from 'react'
import { adminExerciseReviews, adminResolveExerciseReview } from '../../lib/admin.js'
import { labelOf } from '../../lib/muscles.js'
import { useAliveRef } from '../../hooks/useAliveRef.js'
import { useRevealFocus } from '../../hooks/useRevealFocus.js'
import MenuRow from '../ui/MenuRow.jsx'

function muscles(card) {
  const primary = [card.muscle_group, labelOf(card.submuscle)].filter(Boolean).join(' / ')
  const secondary = card.secondary.map(labelOf).join(', ')
  return (primary || 'Не указаны') + (secondary ? `. Вторичные — ${secondary}` : '')
}

export default function ExerciseReviews() {
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const alive = useAliveRef()
  const reveal = useRevealFocus(open ? 'reviews' : null)

  async function load() {
    setBusy(true)
    setMessage('')
    try {
      const list = await adminExerciseReviews()
      if (alive.current) setRows(list)
    } catch {
      if (alive.current) setMessage('Не удалось загрузить предложения.')
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  async function resolve(row, apply) {
    setBusy(true)
    setMessage('')
    try {
      const saved = await adminResolveExerciseReview(row, apply)
      if (!alive.current) return
      setRows(current => current.filter(item => item.revision !== row.revision))
      setMessage(saved ? (apply ? 'Разметка обновлена.' : 'Предложение закрыто.') : 'Карточка уже изменилась. Обнови список.')
    } catch {
      if (alive.current) setMessage('Не удалось сохранить решение. Обнови список и попробуй еще раз.')
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  return <section ref={reveal}>
    <MenuRow icon="check" kind="expand" title="Проверка мышц" open={open} onClick={() => {
      setOpen(!open)
      if (!open && !busy) void load()
    }} />
    {open && <>
      {rows?.map(row => <article className="card" key={row.revision}>
        <strong>{row.card.name}</strong>
        <p>Сейчас — {muscles(row.card)}</p>
        {row.status === 'suggest' && <p>Предложение — {muscles(row.result)}</p>}
        <p>{row.status === 'unclear' && 'Нужно уточнить. '}{row.result.reason}</p>
        <div className="btn-row">
          <button className="btn ghost" disabled={busy} onClick={() => resolve(row, false)}>Оставить как есть</button>
          {row.status === 'suggest' && <button className="btn primary" disabled={busy}
            onClick={() => resolve(row, true)}>Применить</button>}
        </div>
      </article>)}
      <p role="status">{message || (busy ? 'Подождите…' : rows?.length === 0 ? 'Предложений пока нет.' : '')}</p>
      <button className="btn ghost" disabled={busy} onClick={load}>Обновить список</button>
    </>}
  </section>
}
