// ============================================================================
// «В сети» (v8.6.0): отметка «я открыл приложение» и отметки тех, кого я вижу.
// Сервер — supabase/presence.sql (touch_my_presence / presence_visible, права в SQL:
// видно ровно тех, кого видно в Ленте). Чистая логика статуса — lib/presence.js.
//
// Не через очереди sync.js: отметка — сигнал устройства «сейчас», а не данные
// человека; офлайн ее незачем копить (как подписка на пуши). Чтение — витрина без
// кэша на диске: устаревшее «в сети» хуже, чем никакого.
// ============================================================================
import { supabase, hasSession } from './supabase.js'
import { withTimeout } from '../lib/withTimeout.js'

// Устройство отмечается не чаще раза в 2 минуты (сервер и так пишет не чаще раза в
// минуту): «в сети» — отметка за последние 5 минут (lib/presence.js ONLINE_MS).
export const TOUCH_EVERY_MS = 2 * 60 * 1000
// Чужие отметки перечитываем раз в четыре секунды, пока экран с ними открыт.
export const FETCH_EVERY_MS = 4000
export const TAB_HEARTBEAT_MS = 10_000

let lastTouch = -Infinity
// Никогда не бросает: «в сети» не стоит ни одной ошибки на экране.
export async function touchPresence(userId, now = Date.now()) {
  if (!userId || (typeof navigator !== 'undefined' && navigator.onLine === false)) return
  if (now - lastTouch < TOUCH_EVERY_MS - 5000) return
  try {
    if (!(await hasSession(userId))) return
    lastTouch = now
    await withTimeout(supabase.rpc('touch_my_presence'), 8000)
  } catch { /* не критично: отметимся в следующий раз */ }
}

// Старый сервер до наката миграции — прежняя отметка раз в две минуты.
let legacyUntil = 0
export async function markPresenceTab(userId, tabId, revision, visible) {
  if (!userId || navigator.onLine === false) return
  try {
    if (Date.now() >= legacyUntil) {
      if (!(await hasSession(userId))) return
      const { error } = await withTimeout(supabase.rpc('set_presence_tab', {
        p_user: userId, p_tab: tabId, p_revision: revision, p_visible: visible,
      }), 8000)
      if (error?.code !== 'PGRST202') return
      legacyUntil = Date.now() + 60_000
    }
    if (visible) await touchPresence(userId)
  } catch { /* после обрыва связи вкладка сама истечет */ }
}

// Общий для всех экранов снимок: Map(userId → last_seen_at ISO).
let snapshot = new Map()
let fetchedAt = -Infinity
let inflight = null
let generation = 0
const listeners = new Set()

export function getPresence() {
  return snapshot
}

export function subscribePresence(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

// Перечитать отметки (не чаще FETCH_EVERY_MS, параллельные вызовы — один запрос).
// Нет функции на сервере, сети или сессии — снимок не трогаем.
export async function refreshPresence(userId, { force = false, now = Date.now() } = {}) {
  if (!userId) return snapshot
  // Обновляем точку и при потере связи у наблюдателя.
  if ([...snapshot.values()].some(v => v?.onlineUntil > 0 && v.onlineUntil <= now)) {
    snapshot = new Map([...snapshot].map(([id, v]) => [id,
      v?.onlineUntil <= now ? { ...v, onlineUntil: 0 } : v]))
    for (const fn of listeners) fn()
  }
  if (navigator.onLine === false) return snapshot
  const period = now < legacyUntil ? 60_000 : FETCH_EVERY_MS
  if (!force && now - fetchedAt < period - 100) return snapshot
  if (inflight) return inflight
  const current = generation
  inflight = (async () => {
    try {
      if (!(await hasSession(userId))) return snapshot
      let res
      if (now >= legacyUntil) {
        res = await withTimeout(supabase.rpc('presence_visible_now'), 8000)
        if (res.error?.code === 'PGRST202') legacyUntil = now + 60_000
      }
      if (now < legacyUntil) res = await withTimeout(supabase.rpc('presence_visible'), 8000)
      if (current !== generation || res.error || !Array.isArray(res.data)) return snapshot
      fetchedAt = now
      snapshot = new Map(res.data.filter(r => r?.user_id).map(r => [r.user_id,
        r.online_ms == null ? r.last_seen_at : {
          lastSeen: r.last_seen_at, onlineUntil: r.online_ms > 0 ? now + r.online_ms : 0,
        }]))
      for (const fn of listeners) fn()
      return snapshot
    } catch {
      return snapshot
    } finally {
      if (current === generation) inflight = null
    }
  })()
  return inflight
}

// Для тестов и выхода из учетки: чужие отметки другому человеку не показываем.
export function resetPresence() {
  generation++
  legacyUntil = 0
  snapshot = new Map()
  fetchedAt = -Infinity
  lastTouch = -Infinity
  inflight = null
  for (const fn of listeners) fn()
}
