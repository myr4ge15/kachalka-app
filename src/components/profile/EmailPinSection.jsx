import { useState } from 'react'
import { enrollEmailPin, getEmailPinLogin } from '../../lib/auth.js'
import { useAliveRef } from '../../hooks/useAliveRef.js'
import EmailPinSetupForm from '../auth/EmailPinSetupForm.jsx'
import MenuRow from '../ui/MenuRow.jsx'

export default function EmailPinSection({ userId }) {
  const alive = useAliveRef()
  const [open, setOpen] = useState(false)
  const [login, setLogin] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function check() {
    setBusy(true)
    setError('')
    try {
      const current = await getEmailPinLogin(userId)
      if (alive.current) { setLogin(current); setOpen(!current) }
    } catch { if (alive.current) setError('Для настройки входа подключись к интернету и попробуй еще раз.') }
    finally { if (alive.current) setBusy(false) }
  }

  async function save(credentials) {
    setBusy(true)
    setError('')
    try {
      await enrollEmailPin(userId, credentials)
      if (alive.current) { setLogin(credentials.login); setOpen(false) }
    } catch (err) {
      if (alive.current) setError(err.message || 'Не удалось сохранить логин и PIN.')
    } finally { if (alive.current) setBusy(false) }
  }

  if (open) return <EmailPinSetupForm onSave={save} onBack={() => { setOpen(false); setError('') }} busy={busy} error={error} />
  return <>
    <MenuRow icon="key" title="Вход по логину и PIN" disabled={busy} onClick={check}
      sub={busy ? 'Проверяю…' : login ? `Настроен · ${login}` : 'Настроить или посмотреть свой логин'} />
    {error && <p role="alert" className="error">{error}</p>}
  </>
}
