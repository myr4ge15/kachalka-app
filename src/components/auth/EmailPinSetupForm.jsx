import { useState } from 'react'
import { loginProblem, normalizeLogin } from '../../lib/login.js'
import LoginField from './LoginField.jsx'
import NewPinFields, { newPinProblem } from '../recovery/NewPinFields.jsx'
import BackButton from '../ui/BackButton.jsx'

export default function EmailPinSetupForm({ registration = false, onSave, onBack, busy, error }) {
  const [name, setName] = useState('')
  const [login, setLogin] = useState('')
  const [pin, setPin] = useState('')
  const [repeat, setRepeat] = useState('')
  const [problem, setProblem] = useState('')

  function submit(event) {
    event.preventDefault()
    if (busy) return
    const invalidName = registration && (!name.trim() || Array.from(name.trim()).length > 30)
    const message = loginProblem(login) || (invalidName && 'Введи имя длиной от 1 до 30 символов.') || newPinProblem(pin, repeat)
    setProblem(message)
    if (!message) onSave({ login: normalizeLogin(login), pin, ...(registration ? { name: name.trim() } : {}) })
  }

  return (
    <form className="invite-form" onSubmit={submit} onChange={() => setProblem('')} noValidate>
      <div className="login-form-head">
        <BackButton label={registration ? 'Назад к входу' : 'Закрыть'} onClick={onBack} disabled={busy} />
        {registration ? <h1 className="title">Создать аккаунт</h1> : <h3>Вход по логину и PIN</h3>}
      </div>
      <LoginField value={login} onChange={setLogin} disabled={busy} required />
      {registration && <label className="field">
        <span className="field-lab">Имя в журнале</span>
        <input className="admin-input" autoComplete="nickname" required value={name} disabled={busy}
          onChange={event => setName(event.target.value)} />
      </label>}
      <NewPinFields pin={pin} pin2={repeat} onPin={setPin} onPin2={setRepeat} disabled={busy} />
      {(problem || error) && <p className="error" role="alert">{problem || error}</p>}
      <button className="btn primary" type="submit" disabled={busy}>
        {busy ? 'Сохраняю…' : registration ? 'Создать профиль' : 'Сохранить логин и PIN'}
      </button>
    </form>
  )
}
