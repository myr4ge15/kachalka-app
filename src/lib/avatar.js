// ============================================================================
// Аватар (ЛК фаза 2c) — клиентское сжатие + загрузка в Supabase Storage.
//
// Обязательное сжатие на клиенте: ≤512px по большей стороне (до v6.18.0 — 256), JPEG ~0.8
// (~50–120 КБ). Public bucket `avatars`, путь `${userId}/avatar.jpg` (RLS пускает
// запись только владельцу по первому сегменту пути == app_uid()). После аплоада
// публичный URL пишем в users.avatar_url через SECURITY DEFINER set_my_avatar_url.
//
// fitDimensions вынесена отдельно (чистая, без DOM) — ее и юнит-тестим.
// ============================================================================
import { supabase } from '../db/supabase.js'

export const AVATAR_UPLOAD_PX = 512

// Вписать (w,h) в квадрат max, сохраняя пропорции; апскейл не делаем (scale≤1).
export function fitDimensions(w, h, max = 256) {
  const longest = Math.max(w, h)
  const scale = longest > 0 ? Math.min(1, max / longest) : 1
  return {
    w: Math.max(1, Math.round(w * scale)),
    h: Math.max(1, Math.round(h * scale)),
  }
}

// HEIC/HEIF (формат фото iPhone по умолчанию) <img> не декодирует нигде, кроме
// Safari/WebKit → аватар с айфона падал на onerror. Распознаем такой файл и
// конвертируем в JPEG до сжатия. Определяем по MIME, расширению и magic-bytes
// (ISO-BMFF box `ftyp` + brand) — браузеры часто отдают для HEIC пустой type.
const HEIF_BRANDS = new Set([
  'heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs',
  'mif1', 'msf1', 'heif',
])

export async function isHeic(file) {
  if (/image\/hei[cf]/i.test(file.type || '')) return true
  if (/\.(heic|heif)$/i.test(file.name || '')) return true
  try {
    const buf = new Uint8Array(await file.slice(0, 16).arrayBuffer())
    if (buf.length < 12) return false
    const at = (i) => String.fromCharCode(buf[i], buf[i + 1], buf[i + 2], buf[i + 3])
    return at(4) === 'ftyp' && HEIF_BRANDS.has(at(8).toLowerCase())
  } catch {
    return false
  }
}

const HEIC_TIMEOUT_MS = 20000

// Привести файл к декодируемому <img> виду: HEIC → JPEG (heic2any грузим лениво,
// только когда реально нужен, чтобы не тянуть libheif в основной бандл).
// Экспорт — для ручной обрезки (components/profile/AvatarCropper.jsx).
export async function toDecodableFile(file) {
  if (!(await isHeic(file))) return file
  let heic2any
  try {
    ;({ default: heic2any } = await import('heic2any'))
  } catch {
    throw new Error('Не удалось загрузить конвертер HEIC')
  }
  // heic2any конвертирует в воркере и его ошибку не обрабатывает: если воркер не
  // стартовал (CSP, старый браузер), промис висит вечно. Ограничиваем ожидание.
  let timer
  const out = await Promise.race([
    heic2any({ blob: file, toType: 'image/jpeg', quality: 0.9 }),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Не удалось прочитать HEIC-фото. Выбери JPEG или PNG.')), HEIC_TIMEOUT_MS)
    }),
  ]).finally(() => clearTimeout(timer))
  const blob = Array.isArray(out) ? out[0] : out
  return new File([blob], 'avatar.jpg', { type: 'image/jpeg' })
}

// Загрузить File в HTMLImageElement (через object URL, который потом отзываем).
// URL отзываем после загрузки/ошибки, но картинку уже декодированной отдаем
// наружу — drawImage по ней безопасен.
function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => { resolve(img); URL.revokeObjectURL(url) }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Не удалось прочитать изображение')) }
    img.src = url
  })
}

// Сжать картинку до JPEG ≤max px по большей стороне. Возвращает Blob.
export async function compressToJpeg(file, max = 256, quality = 0.8) {
  const img = await loadImage(await toDecodableFile(file))
  const { w, h } = fitDimensions(img.naturalWidth || img.width, img.naturalHeight || img.height, max)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  ctx.drawImage(img, 0, 0, w, h)
  const blob = await new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Сжатие не удалось'))), 'image/jpeg', quality)
  )
  return blob
}

// Ручная обрезка (15.10.2026): квадрат исходной картинки rect {sx, sy, size} (lib/avatarCrop.js
// cropRect) → JPEG out×out. Апскейла нет: маленький квадрат остается своего размера.
export async function cropToJpeg(img, rect, out = AVATAR_UPLOAD_PX, quality = 0.8) {
  const side = Math.max(1, Math.round(Math.min(out, rect.size)))
  const canvas = document.createElement('canvas')
  canvas.width = side
  canvas.height = side
  canvas.getContext('2d').drawImage(img, rect.sx, rect.sy, rect.size, rect.size, 0, 0, side, side)
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Сжатие не удалось'))), 'image/jpeg', quality)
  )
}

// Сжать → залить (upsert) → записать публичный URL через RPC. Возвращает URL.
// К URL добавляем ?v=<ts> — путь фиксированный (upsert), и без этого CDN/браузер
// показывали бы старую картинку после замены.
export async function uploadMyAvatar(userId, file) {
  // 512 px (v6.18.0, было 256): аватар теперь раскрывается крупно (AvatarZoom). JPEG 0.8
  // такого размера — ~50–120 КБ, в лимит бакета (256 КБ) входит с запасом.
  return uploadAvatarBlob(userId, await compressToJpeg(file, AVATAR_UPLOAD_PX))
}

// Залить готовый JPEG (после ручной обрезки или сжатия) и записать URL.
export async function uploadAvatarBlob(userId, blob) {
  const path = `${userId}/avatar.jpg`
  const up = await supabase.storage
    .from('avatars')
    .upload(path, blob, { upsert: true, contentType: 'image/jpeg', cacheControl: '0' })
  if (up.error) throw up.error

  const { data } = supabase.storage.from('avatars').getPublicUrl(path)
  const url = `${data.publicUrl}?v=${Date.now()}`
  const rpc = await supabase.rpc('set_my_avatar_url', { p_url: url })
  if (rpc.error) throw rpc.error
  return url
}
