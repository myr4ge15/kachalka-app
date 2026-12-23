import Chevron from '../ui/Chevron.jsx'
import { useState } from 'react'
import { fmtRecordValue, fmtPace } from '../../lib/metric.js'
import { pluralize } from '../../lib/plural.js'

// Список личных рекордов профиля (тап по строке → «Прогресс»). Презентационный:
// records + onOpenProgress(exId) приходят от ProfileScreen. По умолчанию видны
// первые пять записей, полный список раскрывается по запросу. Золотая звезда
// остается только у жима; значение форматируется по метрике (кг/повт./мин:сек).
// Пустой список → ничего не рендерим.
const PREVIEW_LIMIT = 5

export default function PersonalRecords({ records, onOpenProgress }) {
  const [expanded, setExpanded] = useState(false)
  if (!records?.length) return null
  const hasMore = records.length > PREVIEW_LIMIT
  const visibleRecords = expanded ? records : records.slice(0, PREVIEW_LIMIT)

  return (
    <section className="sec">
      <div className="pr-head">
        <p className="sec-title">Личные рекорды</p>
        <span className="pr-count" aria-label={pluralize(records.length, 'рекорд', 'рекорда', 'рекордов')}>
          {records.length}
        </span>
      </div>
      <ul className="pr-list">
        {visibleRecords.map((r) => (
          <li key={r.exId}>
            <button className="pr-row" onClick={() => onOpenProgress?.(r.exId)}>
              <span className="pr-name">
                <span className="star-slot" aria-hidden="true">
                  {/* 🏅 = упражнение рейтинга. ★/⭐ с v6.5.0 значит «избранное» в пикере. */}
                  {r.isBench && <span className="star" title="Упражнение рейтинга">🏅</span>}
                </span>
                <span className="txt">{r.name}</span>
              </span>
              <span className="pr-val">
                {fmtRecordValue(r.metric, r.value, r.load)}
                {r.pace ? <span className="pr-pace muted"> · {fmtPace(r.pace)}</span> : null}
                {' '}<Chevron className="arr" />
              </span>
            </button>
          </li>
        ))}
        {hasMore && (
          <li className="pr-more">
            <button
              className="pr-toggle"
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
            >
              <span>{expanded ? 'Свернуть' : `Показать все ${records.length}`}</span>
              <span className="pr-toggle-arr" aria-hidden="true">
                <Chevron toggle open={expanded} size={16} />
              </span>
            </button>
          </li>
        )}
      </ul>
    </section>
  )
}
