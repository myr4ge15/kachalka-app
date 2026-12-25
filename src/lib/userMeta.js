// ============================================================================
// Синк локального `meta` (BACKLOG «Синк локального meta») — ЧИСТАЯ логика.
//
// Часть пользовательских данных исторически лежала только в персональной Dexie-
// meta и терялась при смене устройства/чистке браузера: даты бейджей, настройки
// автопрогрессии, метка «прочитано» в уведомлениях. Серверное хранилище —
// одна маленькая таблица `user_meta(user_id, key, value jsonb, updated_at)`
// (supabase/user-meta.sql), обвязка синка — db/userMeta.js + sync/push|pull.
//
// Здесь только чистые функции (без Dexie/сети): какие ключи синкаем, как
// сливать два состояния и что делать по итогам pull. Сливаем ПО ТИПУ КЛЮЧА, а
// не тупым last-write-wins, потому что для двух из трех ключей LWW теряет данные:
//   - notif_seen_at — водяной знак «прочитано»: берем МАКСИМУМ. Иначе устройство
//     с отставшей меткой откатывает ее назад, и уведомления «всплывают»
//     непрочитанными туда-сюда (пинг-понг между телефоном и ноутом);
//   - badges — карта {badgeId: {at, backfilled}}: ОБЪЕДИНЯЕМ, у каждой вехи
//     держим САМУЮ РАННЮЮ дату. Веха, взятая офлайн на другом устройстве, не
//     должна исчезать, а полученная «живьем» — деградировать до backfilled;
//   - prog — настройки автопрогрессии: связный документ, частичное слияние
//     бессмысленно → last-write-wins по updated_at (кто правил позже, тот прав);
//   - rpe — оценки «как пошло» по тренировкам: ОБЪЕДИНЕНИЕ по (workoutId,
//     exerciseId), LWW только на спорной паре. История дописывается, а не
//     переписывается: оценка, поставленная офлайн на телефоне, не должна
//     исчезать после синка с ноутбука (правило слияния — в lib/rpe.js);
//   - accent — выбранный акцент {id, hue} (v6.2.0): связная настройка → LWW.
//     Применение на устройстве (CSS + localStorage для сплэша) — hooks/useAccentSync.
//   - fav — избранные упражнения, массив id (v6.5.0, lib/favorites.js): LWW.
//     Объединение «воскрешало» бы звезду, снятую на другом устройстве.
//   - body — «Вес и замеры» (PLAN-body-metrics.md, lib/body.js): записи —
//     ОБЪЕДИНЕНИЕ по id (внутри — поздняя правка, удаление — надгробие), цель и
//     настройки — LWW. Взвешивание, записанное офлайн на двух телефонах, не теряется.
// ============================================================================
import { cmpIsoAsc } from './cmp.js'
import { mergeRpe } from './rpe.js'
import { eligibleBadgeMap } from './personalBadges.js'
import { mergeThreadSeen } from './threadSeen.js'
import { mergeBody } from './body.js'

// Синкаемые ключи. Значение — «род» ключа: локальный ключ в Dexie-meta это
// `${kind}_${userId}`, серверный key — сам kind (владелец там колонкой).
// ⚠️ Расширять ОДНОВРЕМЕННО с белым списком в upsert_user_meta (канон —
// supabase/migrations/20261225100000_thread_seen.sql), иначе push упрется в `unknown user_meta key`.
// Новый род — В КОНЕЦ: push идет по порядку, и не накатанный на сервер род
// падает последним, не мешая уже известным.
export const SYNCED_KINDS = ['badges', 'prog', 'notif_seen_at', 'rpe', 'accent', 'fav', 'body', 'thread_seen']

// Локальный ключ персональной meta по роду и пользователю.
export const metaKeyFor = (kind, userId) => `${kind}_${userId}`

// Стабильная сериализация для сравнения значений (порядок ключей объекта не
// должен влиять на «изменилось ли»): рекурсивно сортируем ключи.
function stable(v) {
  if (Array.isArray(v)) return v.map(stable)
  if (v && typeof v === 'object') {
    const out = {}
    for (const k of Object.keys(v).sort()) out[k] = stable(v[k])
    return out
  }
  return v
}

// Равны ли два значения meta (null и undefined считаем одним «пусто»).
export function sameMetaValue(a, b) {
  if (a == null && b == null) return true
  return JSON.stringify(stable(a)) === JSON.stringify(stable(b))
}

// Слияние карты бейджей: объединение по badgeId, у каждой вехи — самая ранняя
// дата получения. backfilled (историческая разметка, не показывается на
// колокольчике) остается true, только если ОБЕ стороны считают веху исторической:
// «живое» получение важнее и не должно тихо превращаться в backfill.
function mergeBadges(local, remote) {
  const a = eligibleBadgeMap(local)
  const b = eligibleBadgeMap(remote)
  const out = {}
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[id]
    const y = b[id]
    if (!x) { out[id] = y; continue }
    if (!y) { out[id] = x; continue }
    out[id] = {
      ...x,
      ...y,
      at: cmpIsoAsc(x.at, y.at) <= 0 ? x.at : y.at,
      backfilled: Boolean(x.backfilled) && Boolean(y.backfilled),
    }
  }
  return out
}

// Слить локальное и серверное значение одного ключа. localAt/remoteAt — время
// последней правки каждой стороны (нужно только для LWW-родов).
export function mergeMetaValue({ kind, local, remote, localAt, remoteAt }) {
  if (remote == null) return local ?? null
  if (local == null) return remote
  switch (kind) {
    case 'thread_seen':
      return mergeThreadSeen(local, remote)
    case 'notif_seen_at':
      // Обе стороны — ISO-строка. Максимум = «прочитано» не откатывается назад.
      return cmpIsoAsc(local, remote) >= 0 ? local : remote
    case 'badges':
      return mergeBadges(local, remote)
    case 'rpe':
      // Объединение карт оценок; на спорной паре (workoutId, exerciseId)
      // выигрывает сторона, правившая позже. При равенстве — локальная, как и у
      // LWW-родов ниже.
      return mergeRpe(local, remote, cmpIsoAsc(localAt, remoteAt) >= 0)
    case 'body':
      return mergeBody(local, remote, cmpIsoAsc(localAt, remoteAt) >= 0)
    default:
      // prog и все будущее без своего правила — last-write-wins. Часы разные
      // (локальные vs серверные), но расхождение в секунды роли не играет:
      // спор возможен, только если один и тот же ключ правили на двух
      // устройствах между синками. При равенстве оставляем локальное.
      return cmpIsoAsc(localAt, remoteAt) >= 0 ? local : remote
  }
}

// Решение по одному ключу после pull. Возвращает:
//   value — что должно лежать локально;
//   write — надо ли перезаписать локальное значение (не дергаем useLiveQuery зря);
//   dirty — надо ли отправить результат на сервер (слияние дало не то, что там);
//   at    — новая отметка времени в состоянии синка.
// hasRemote=false (строки на сервере еще нет) — это первый залив: локальное
// значение помечаем dirty, чтобы ближайший push его забэкофиллил.
//
// base — серверный updated_at, который это устройство видело последним (принял
// pull или вернул push); localDirty — есть неотправленная локальная правка. Если
// сервер с base НЕ менялся, а локально есть правка, она сделана поверх уже
// известной серверной версии — побеждает без сравнения часов. Раньше в этом случае
// сравнивались часы телефона (at правки) с серверными: у телефона, отстающего на
// 15 с, звезда, поставленная через 10 с после синка, «проигрывала» собственной
// прошлой версии и исчезала (РЕВЬЮ-КОДА-2026-10-02, п. 19). LWW по часам остается
// только для настоящего спора — сервер изменился (другое устройство) после base.
export function planMetaSync({ kind, local, remote, localAt, remoteAt, hasRemote, now, base = '', localDirty = false }) {
  if (!hasRemote) {
    return { value: local ?? null, write: false, dirty: local == null ? 0 : 1, at: localAt ?? now, base: '' }
  }
  if (localDirty && local != null && base && remoteAt === base) {
    return { value: local, write: false, dirty: 1, at: localAt || now, base }
  }
  const value = mergeMetaValue({ kind, local, remote, localAt, remoteAt })
  const matchesRemote = sameMetaValue(value, remote)
  return {
    value,
    write: !sameMetaValue(value, local),
    dirty: matchesRemote ? 0 : 1,
    // Победило серверное состояние → берем серверный watermark; иначе значение
    // еще поедет наверх, отметку ставим локальную (ее перепишет push).
    at: matchesRemote ? remoteAt : now,
    base: remoteAt,
  }
}
