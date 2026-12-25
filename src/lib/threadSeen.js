// Время из снимка сервера, а не из часов телефона. PostgreSQL хранит микросекунды.
export function eventTime(iso) {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return 0
  const fraction = /\.(\d+)/.exec(iso)?.[1] ?? ''
  return ms * 1000 + Number(fraction.padEnd(6, '0').slice(3, 6))
}

// Одна отметка на тренировку. При равных датах порядок совпадает с SQL (C).
export function mergeThreadSeen(left, right) {
  const times = new Map()
  for (const map of [left, right]) {
    for (const [id, at] of Object.entries(map ?? {})) {
      if (Number.isSafeInteger(at) && at > (times.get(id) ?? 0)) times.set(id, at)
    }
  }
  return Object.fromEntries([...times]
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, 512))
}

export function threadTime(comments, userId, workoutId, cachedReactions) {
  let at = 0
  const legacy = new Set()
  for (const c of comments) {
    if (c.pending) continue
    at = Math.max(at, eventTime(c.created_at))
    if (c.user_id === userId) {
      if (!('last_reaction_at' in c)) legacy.add(c.id)
      at = Math.max(at, eventTime(c.last_reaction_at))
    }
  }
  // Старые офлайн-снимки еще не содержат времени реакций.
  for (const r of cachedReactions ?? []) {
    if (r.workoutId === workoutId && legacy.has(r.commentId)) at = Math.max(at, eventTime(r.at))
  }
  return at
}
