import { useEffect, useState } from 'react'
import { IS_BETA } from '../lib/appVersion.js'
import { db } from '../db/local.js'
import { supabase, sessionAppUserId } from '../db/supabase.js'

// Stored URLs may use the old backend host. Only take the object path from
// them. All authenticated downloads go through the configured project.
const avatarPath = /^\/storage\/v1\/object\/public\/avatars\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\/avatar\.jpg)$/i

export function useAvatarUrl(url) {
  const [loaded, setLoaded] = useState(null)
  const database = IS_BETA ? db : null
  useEffect(() => {
    if (!IS_BETA || !database || !url) return
    let address
    try { address = new URL(url) } catch { return }
    const path = avatarPath.exec(address.pathname)?.[1]
    if (!path) return
    const owner = path.split('/')[0]
    let loadedToken
    let controller
    let blobUrl
    function clear() {
      controller?.abort()
      if (blobUrl) URL.revokeObjectURL(blobUrl)
      blobUrl = null
      loadedToken = null
    }
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      const viewer = sessionAppUserId(session)
      // A repeated sign-in event also fires when the app regains focus.
      if (db === database && owner === viewer && blobUrl && loadedToken === session?.access_token) return
      clear()
      setLoaded(null)
      if (!viewer || !session.access_token || db !== database || database.name !== 'gym_app_' + viewer) return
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
          if (!file || signal.aborted || db !== database) return
          blobUrl = URL.createObjectURL(file.slice(0, file.size, 'image/jpeg'))
          loadedToken = session.access_token
          setLoaded({ url, database, blobUrl })
        } catch { /* The avatar falls back to the participant's initial. */ }
      }, 0)
    })
    return () => { data.subscription.unsubscribe(); clear() }
  }, [url, database])
  if (!IS_BETA) return url
  return loaded && loaded.url === url && loaded.database === database ? loaded.blobUrl : null
}
