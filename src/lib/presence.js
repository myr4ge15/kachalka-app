// «В сети» и «был(а) …» (v8.6.0, обращения fb_34573163 и fb_d3fe3a5c). Чистая логика:
// отметка «открыл приложение» → статус для профиля друга и точка на аватарке.
// Старые клиенты сообщают только время визита. Новые получают также срок действия статуса.

export const ONLINE_MS = 5 * 60 * 1000

export function isOnline(lastSeen, now = Date.now()) {
  if (!lastSeen) return false
  if (typeof lastSeen === 'object' && 'onlineUntil' in lastSeen) return now < lastSeen.onlineUntil
  const t = new Date(lastSeen).getTime()
  return Number.isFinite(t) && now - t < ONLINE_MS
}

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']
const pad = (n) => String(n).padStart(2, '0')
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

// Глагол по полу из ростера: m → «был», f → «была», не задан → «был(а)».
export function wasVerb(sex) {
  return sex === 'f' ? 'была' : sex === 'm' ? 'был' : 'был(а)'
}

// Строка под именем в профиле друга. null — отметки нет (еще не заходил с новой версии
// или сервер без presence.sql): лучше промолчать, чем написать «давно».
export function presenceLabel(lastSeen, { sex = null, now = Date.now() } = {}) {
  if (!lastSeen) return null
  const seen = new Date(lastSeen.lastSeen ?? lastSeen)
  const t = seen.getTime()
  if (!Number.isFinite(t)) return null
  if (isOnline(lastSeen, now)) return 'в сети'
  const verb = wasVerb(sex)
  const mins = Math.floor((now - t) / 60000)
  if (mins < 1) return `${verb} только что`
  if (mins < 60) return `${verb} ${mins} мин назад`
  const nowD = new Date(now)
  const day = startOfDay(nowD)
  if (t >= day) return `${verb} сегодня в ${hm(seen)}`
  if (t >= day - 24 * 3600 * 1000) return `${verb} вчера в ${hm(seen)}`
  const date = `${seen.getDate()} ${MONTHS[seen.getMonth()]}`
  return seen.getFullYear() === nowD.getFullYear() ? `${verb} ${date}` : `${verb} ${date} ${seen.getFullYear()}`
}
