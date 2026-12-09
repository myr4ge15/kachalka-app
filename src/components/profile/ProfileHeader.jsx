import { useRef, useState } from 'react'
import { setCachedAvatar, setCachedName } from '../../db/repo.js'
import { syncNow } from '../../db/sync.js'
import { setName, LoginError } from '../../lib/auth.js'
import { cropToJpeg, toDecodableFile, uploadAvatarBlob } from '../../lib/avatar.js'
import AvatarCropper from './AvatarCropper.jsx'
import { showToast } from '../ui/Toast.jsx'
import { AvatarPic } from '../ui/Avatar.jsx'
import PencilIcon from '../ui/PencilIcon.jsx'
import { useAliveRef } from '../../hooks/useAliveRef.js'
import Icon from '../ui/Icon.jsx'

// Шапка Профиля: аватар (смена по тапу) + имя (инлайн-редактор) + метка «админ»
// (фаза 2c; вынесено из ProfileScreen в v6.14.1).
// Пропсы: user {id,name,role}, avatarUrl, onRenamed(name).
export default function ProfileHeader({ user, avatarUrl, onRenamed }) {
  const avatarInput = useRef(null)
  const aliveRef = useAliveRef()

  // ── Аватар ──
  // Выбрал фото → ручная обрезка (15.10.2026, AvatarCropper) → «Готово» → загрузка.
  const [avBusy, setAvBusy] = useState(false)
  const [cropFile, setCropFile] = useState(null)
  async function onPickAvatar(e) {
    const file = e.target.files?.[0]
    e.target.value = '' // позволить выбрать тот же файл повторно
    if (!file) return
    if (!navigator.onLine) {
      showToast({ icon: 'camera', title: 'Нужна сеть', sub: 'Аватар загружается онлайн.' })
      return
    }
    setAvBusy(true)
    try {
      const ready = await toDecodableFile(file) // HEIC с iPhone → JPEG
      if (aliveRef.current) setCropFile(ready)
    } catch (err) {
      showToast({ icon: 'alert', title: 'Не удалось открыть фото', sub: String(err?.message ?? err) })
    } finally {
      if (aliveRef.current) setAvBusy(false)
    }
  }
  async function onCropped(img, rect) {
    setAvBusy(true)
    try {
      const url = await uploadAvatarBlob(user.id, await cropToJpeg(img, rect))
      await setCachedAvatar(user.id, url) // мгновенно обновить шапку/ЛК до pull
      if (aliveRef.current) setCropFile(null)
      showToast({ icon: 'camera', title: 'Аватар обновлен' })
    } catch (err) {
      showToast({ icon: 'alert', title: 'Не удалось загрузить', sub: String(err?.message ?? err) })
    } finally {
      if (aliveRef.current) setAvBusy(false)
    }
  }

  // ── Имя ──
  const [nameEditing, setNameEditing] = useState(false)
  const [nameVal, setNameVal] = useState('')
  const [nameErr, setNameErr] = useState('')
  const [nameBusy, setNameBusy] = useState(false)

  function openName() { setNameVal(user.name ?? ''); setNameErr(''); setNameEditing(true) }
  async function saveName() {
    setNameErr('')
    const clean = nameVal.trim()
    if (clean.length < 1 || clean.length > 30) { setNameErr('Имя — от 1 до 30 символов.'); return }
    if (clean === user.name) { setNameEditing(false); return }
    setNameBusy(true)
    try {
      const saved = await setName(user.id, clean)
      await setCachedName(user.id, saved) // пикер входа/кэш — сразу новое имя
      onRenamed?.(saved)                  // шапка + localStorage профиля
      if (aliveRef.current) setNameEditing(false)
      showToast({ icon: 'pencil', title: 'Имя обновлено' })
      // Имя в Ленте/лидерборде приходит join'ом с сервера — освежим на pull.
      if (navigator.onLine) syncNow(user.id)
    } catch (e) {
      if (aliveRef.current) setNameErr(e instanceof LoginError ? e.message : 'Не удалось сменить имя.')
    } finally {
      if (aliveRef.current) setNameBusy(false)
    }
  }

  return (
    <div className="prof-head">
      {/* Кнопка, а не <label> со скрытым полем (UI-ревью 23.10): так ее видит скринридер и клавиатура. */}
      <button type="button" className={'avatar-edit' + (avBusy ? ' busy' : '')} aria-label="Сменить аватар"
        disabled={avBusy} onClick={() => avatarInput.current?.click()}>
        <AvatarPic name={user.name} url={avatarUrl} className="avatar-lg" />
        <span className="avatar-cam" aria-hidden="true">{avBusy ? '…' : <Icon name="camera" size={13} strokeWidth={2.2} />}</span>
      </button>
      <input ref={avatarInput} type="file" accept="image/*" onChange={onPickAvatar} disabled={avBusy} hidden />
      {cropFile && (
        <AvatarCropper file={cropFile} busy={avBusy} onCancel={() => setCropFile(null)} onDone={onCropped} />
      )}
      <div className="prof-id">
        {nameEditing ? (
          <div className="name-editor">
            <input
              className="name-input"
              type="text"
              maxLength={30}
              value={nameVal}
              onChange={(e) => setNameVal(e.target.value)}
              aria-label="Новое имя"
              autoFocus
            />
            {nameErr && <p className="name-err" role="alert">{nameErr}</p>}
            <div className="name-editor-actions">
              <button className="btn ghost" onClick={() => setNameEditing(false)} disabled={nameBusy}>Отмена</button>
              <button className="btn primary" onClick={saveName} disabled={nameBusy}>
                {nameBusy ? 'Сохраняю…' : 'Сохранить'}
              </button>
            </div>
          </div>
        ) : (
          <div className="prof-name">
            <span className="txt">{user.name}</span>
            <button className="name-edit" onClick={openName} aria-label="Изменить имя"><PencilIcon size={18} /></button>
          </div>
        )}
        {user.role === 'admin' && <span className="role-badge">админ</span>}
      </div>
    </div>
  )
}
