import { createContext, useContext, useEffect, useState } from 'react'
import { IS_BETA } from '../lib/appVersion.js'
import { db } from '../db/local.js'
import { supabase, sessionAppUserId } from '../db/supabase.js'

// Stored URLs may use the old backend host. Only take the object path from
// them. All authenticated downloads go through the configured project.
const avatarPath = /^\/storage\/v1\/object\/public\/avatars\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\/avatar\.jpg)$/i

// В Ленте свой снимок уже загружается для шапки. Используем его и в
// рейтинге, и во всех карточках, пока совпадает URL вместе с версией.
export const MyAvatarContext = createContext(null)

export function useAvatarUrl(url) {
  const mine = useContext(MyAvatarContext)
  const shared = Boolean(url && mine?.source === url)
  const [loaded, setLoaded] = useState(null)
  const database = IS_BETA ? db : null
  useEffect(() => {
    if (!IS_BETA || !database || !url || shared) return
    let address
    try { address = new URL(url) } catch { return }
    const path = avatarPath.exec(address.pathname)?.[1]
    if (!path) return
    const owner = path.split('/')[0]
    let requestToken
    let controller
    let blobUrl
    function clear() {
      controller?.abort()
      if (blobUrl) URL.revokeObjectURL(blobUrl)
      blobUrl = null
      requestToken = null
    }
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      const viewer = sessionAppUserId(session)
      const active = viewer && session.access_token && db === database && database.name === 'gym_app_' + viewer
      const own = active && owner === viewer
      // Повторный SIGNED_IN при возврате не прерывает и первый запрос.
      if (own && requestToken === session.access_token) return
      if (own && blobUrl) {
        // При обновлении токена проверяем доступ, сохраняя свой снимок до ответа.
        controller.abort()
      } else {
        clear()
        setLoaded(null)
      }
      if (!active) return
      requestToken = session.access_token
      controller = new AbortController()
      const { signal } = controller
      // Leave the Auth callback before the Functions client requests its token.
      setTimeout(async () => {
        if (signal.aborted) return
        try {
          const { data: file } = await supabase.functions.invoke('avatar-read', {
            body: { owner_id: owner }, signal,
            headers: { Authorization: 'Bearer ' + session.access_token },
          })
          if (signal.aborted || db !== database) return
          if (file) {
            if (!blobUrl) {
              blobUrl = URL.createObjectURL(file.slice(0, file.size, 'image/jpeg'))
              setLoaded({ url, database, blobUrl })
            }
            return
          }
        } catch { /* При отказе снимаем фото, повтор возможен при следующем входе. */ }
        if (!signal.aborted) {
          clear()
          setLoaded(null)
        }
      }, 0)
    })
    return () => { data.subscription.unsubscribe(); clear() }
  }, [url, database, shared])
  if (!IS_BETA) return url
  if (shared) return mine.image
  return loaded && loaded.url === url && loaded.database === database ? loaded.blobUrl : null
}
