import MenuRow from '../ui/MenuRow.jsx'
import { useState } from 'react'
import { deleteEmailAccount, deleteMyAccount, requestDeletionCode, LoginError } from '../../lib/auth.js'
import { exportAllMyData } from '../../db/backup.js'
import { APP_VERSION } from '../../lib/appVersion.js'
import { onlyDigits } from '../../lib/text.js'
import { showToast } from '../ui/Toast.jsx'
import { useRevealFocus } from '../../hooks/useRevealFocus.js'
import { useAliveRef } from '../../hooks/useAliveRef.js'
import Icon from '../ui/Icon.jsx'

// «Удалить аккаунт» в Настройках (П7 «Мой круг», 07.10.2026; сервер — Edge account-delete,
// supabase/account-delete.sql). Решение владельца: сразу и насовсем, с PIN; перед этим —
// предложить скачать свои данные. Учетку админа так не удалить (сервер ответит 409) —
// админу пункт не показываем.
// onDeleted() — App выходит и стирает следы учетки на устройстве (wipeLocalAccount).
export default function DeleteAccount({ user, onDeleted }) {
  const aliveRef = useAliveRef()
  const [open, setOpen] = useState(false)
  const boxRef = useRevealFocus(open)
  const [pin, setPin] = useState('')
  const [sent, setSent] = useState(false)
  const codeLength = user.emailLogin ? 8 : 4
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState('') // '' | 'export' | 'delete'

  if (user.role === 'admin') return null

  function close() { setOpen(false); setSent(false); setPin(''); setErr(''); setBusy('') }

  async function sendCode() {
    setBusy('send'); setErr(''); setPin('')
    try {
      await requestDeletionCode(user.id)
      if (aliveRef.current) setSent(true)
    } catch (e) {
      if (aliveRef.current) setErr(e instanceof LoginError ? e.message : 'Не удалось отправить письмо.')
    } finally {
      if (aliveRef.current) setBusy('')
    }
  }

  async function doExport() {
    setBusy('export')
    try {
      const n = await exportAllMyData(user.id, APP_VERSION)
      if (n !== null) showToast({ icon: 'download', title: 'Файл сохранен', sub: `Тренировок в выгрузке: ${n}` })
    } catch (e) {
      showToast({ icon: 'alert', title: 'Не удалось выгрузить', sub: String(e?.message ?? e) })
    } finally {
      if (aliveRef.current) setBusy('')
    }
  }

  async function doDelete() {
    if (pin.length !== codeLength) { setErr(user.emailLogin ? 'Введи 8 цифр из письма.' : 'Введи свой PIN — 4 цифры.'); return }
    setBusy('delete'); setErr('')
    try {
      if (user.emailLogin) await deleteEmailAccount(user.id, pin)
      else await deleteMyAccount(user.id, pin)
    } catch (e) {
      if (!aliveRef.current) return
      setBusy(''); setPin('')
      if (e instanceof LoginError && e.code === 'locked' && e.retryAfter) {
        setErr(`Слишком много попыток. Попробуй через ${Math.ceil(e.retryAfter / 60)} мин.`)
      } else {
        setErr(e instanceof LoginError ? e.message : 'Не удалось удалить аккаунт.')
      }
      return
    }
    showToast({ emoji: '👋', title: 'Аккаунт удален', sub: 'Все твои данные стерты.' })
    await onDeleted?.()
  }

  if (!open) {
    return <MenuRow kind="action" tone="danger" icon="userx" title="Удалить аккаунт" onClick={() => setOpen(true)} />
  }
  return (
    <div className="danger-confirm" ref={boxRef}>
      <p className="danger-text">
        Аккаунт удалится насовсем: тренировки, шаблоны, цели, аватар, реакции, привязка Telegram
        и код восстановления. Вернуть его нельзя, войти снова — тоже.
      </p>
      <p className="muted invite-note">
        Твои упражнения, которые есть в тренировках друзей, останутся у них. Обращения разработчику
        сохранятся без имени.
      </p>
      <button className="btn ghost" type="button" onClick={doExport} disabled={!!busy}>
        {busy === 'export' ? 'Готовлю файл…' : <><Icon name="download" size={17} /> Сначала скачать мои данные</>}
      </button>
      {user.emailLogin && <button className="btn ghost" type="button" onClick={sendCode} disabled={!!busy}>
        {sent ? 'Отправить новый код удаления' : 'Получить код удаления по почте'}
      </button>}
      {(!user.emailLogin || sent) && <label className="field">
        <span className="field-lab">{user.emailLogin ? 'Код удаления из письма' : 'PIN для подтверждения'}</span>
        <input
          className="pin-input" type={user.emailLogin ? 'text' : 'password'} inputMode="numeric" maxLength={codeLength}
          autoComplete={user.emailLogin ? 'one-time-code' : 'off'} name="del-code" data-lpignore="true" data-1p-ignore
          value={pin} disabled={!!busy}
          onChange={(e) => { setPin(onlyDigits(e.target.value, codeLength)); setErr('') }}
        />
      </label>}
      {err && <p className="pin-err" role="alert">{err}</p>}
      <div className="danger-actions">
        <button className="btn ghost" type="button" onClick={close} disabled={!!busy}>Отмена</button>
        <button className="btn danger" type="button" onClick={doDelete} disabled={!!busy || (user.emailLogin && !sent)}>
          {busy === 'delete' ? 'Удаляю…' : 'Удалить навсегда'}
        </button>
      </div>
    </div>
  )
}
