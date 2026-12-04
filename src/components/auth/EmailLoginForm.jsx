import BackButton from '../ui/BackButton.jsx'
import EmailPinSetupForm from './EmailPinSetupForm.jsx'
import { useEffect, useRef, useState } from 'react'
import { cancelEmailLogin, finishEmailLogin, LoginError, resetPinByEmail, sendEmailCode, verifyEmailCode } from '../../lib/auth.js'
import NewPinFields, { newPinProblem } from '../recovery/NewPinFields.jsx'
import { storageGet, storageRemove, storageSet } from '../../lib/safeStorage.js'
import { onlyDigits } from '../../lib/text.js'

const PENDING = 'gym_app_email_login_pending'

function pendingProfile() {
  try {
    const value = JSON.parse(storageGet('sessionStorage', PENDING))
    if (typeof value?.authId === 'string' && (value.mode === 'register' || value.mode === 'email')) return value
  } catch { /* сброс поврежденной отметки */ }
  return null
}

export const pendingEmailLogin = () => pendingProfile()?.mode ?? null

export default function EmailLoginForm({ mode, onLogin, onBack, backLabel = 'Назад к входу' }) {
  const [pendingAuthId, setPendingAuthId] = useState(() => {
    const pending = pendingProfile()
    return pending?.mode === mode ? pending.authId : null
  })
  const [step, setStep] = useState(() => pendingAuthId ? 'finish' : 'email')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [wait, setWait] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const working = useRef(false)
  const resendAt = useRef(0)
  const creating = mode === 'register'
  const resetting = mode === 'reset'

  useEffect(() => {
    if (wait === 0) return
    const timer = setTimeout(() => setWait(Math.max(0, Math.ceil((resendAt.current - Date.now()) / 1000))), 1000)
    return () => clearTimeout(timer)
  }, [wait])

  async function run(action) {
    if (working.current) return
    if (navigator.onLine === false) {
      setError('Нет сети. Подключись к интернету и попробуй еще раз.')
      return
    }
    working.current = true
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (err) {
      if (err instanceof LoginError && err.code === 'session') {
        storageRemove('sessionStorage', PENDING)
        setPendingAuthId(null)
        setStep('email')
        setCode('')
      } else if (step === 'name' && (!(err instanceof LoginError) ||
        ['network', 'server', 'configured'].includes(err.code))) {
        // Ответ о сохранении мог потеряться. Следующая попытка сначала читает
        // профиль под той же подтвержденной сессией, без повторной записи PIN.
        setStep('finish')
      }
      setError(err instanceof LoginError ? err.message : 'Не удалось завершить запрос. Проверь связь и попробуй еще раз.')
    } finally {
      working.current = false
      setBusy(false)
    }
  }

  async function send() {
    await sendEmailCode(email.trim(), creating)
    resendAt.current = Date.now() + 60_000
    setWait(60)
    setCode('')
    setStep('code')
  }

  async function finish(authId, credentials) {
    const user = await finishEmailLogin(authId, credentials)
    if (!user) {
      setStep('name')
      return
    }
    await onLogin(user)
    storageRemove('sessionStorage', PENDING)
  }

  function submit(event) {
    event.preventDefault()
    if (step === 'email') return run(send)
    if (step === 'code' && resetting) return run(async () => {
      const problem = newPinProblem(pin, pin2)
      if (problem) { setError(problem); return }
      const user = await resetPinByEmail(email.trim(), code, pin)
      try { await onLogin(user) } catch { setError('PIN сменен. Вернись к входу и войди с новым PIN.') }
    })
    if (step === 'code') {
      return run(async () => {
        const authId = await verifyEmailCode(email.trim(), code)
        setPendingAuthId(authId)
        storageSet('sessionStorage', PENDING, JSON.stringify({ mode, authId }))
        try {
          await finish(authId)
        } catch (err) {
          // Код уже принят. При сбое можно продолжить ту же сессию.
          setStep('finish')
          throw err
        }
      })
    }
    if (step === 'finish') return run(() => finish(pendingAuthId))
  }

  async function back() {
    if (working.current) return
    if (step === 'code') {
      setStep('email')
      setPin('')
      setPin2('')
      setError('')
      return
    }
    if (step === 'finish' || step === 'name') {
      working.current = true
      setBusy(true)
      storageRemove('sessionStorage', PENDING)
      await cancelEmailLogin(pendingAuthId).catch(() => {})
    }
    onBack()
  }

  if (step === 'name' && creating) {
    return <EmailPinSetupForm registration busy={busy} error={error} onBack={back}
      onSave={credentials => run(() => finish(pendingAuthId, credentials))} />
  }

  const action = {
    email: 'Отправить код',
    code: resetting ? 'Сохранить PIN и войти' : 'Подтвердить код',
    finish: 'Продолжить вход',
  }[step]

  return (
    <form className="invite-form" onSubmit={submit}>
      <div className="login-form-head">
        <BackButton label={step === 'code' ? 'Изменить почту' : backLabel} disabled={busy} onClick={back} />
        <h1 className="title">{resetting ? 'Сброс PIN по почте' : creating ? 'Создать аккаунт' : 'Войти по почте'}</h1>
      </div>
      {step === 'email' && (
        <label className="field">
          <span className="field-lab">Электронная почта</span>
          <input className="admin-input" type="email" autoComplete="email" autoCapitalize="none" spellCheck={false}
            required value={email} disabled={busy} onChange={(event) => setEmail(event.target.value)} />
        </label>
      )}
      {step === 'code' && (
        <>
          <p className="muted invite-note" role="status">
            {creating ? `Проверь почту ${email.trim()} и введи код из письма.` : 'Если на эту почту зарегистрирован аккаунт, придёт письмо с кодом.'}
          </p>
          <label className="field">
            <span className="field-lab">Код из письма</span>
            <input className="admin-input" type="text" inputMode="numeric" autoComplete="one-time-code"
              required pattern="[0-9]{8}" value={code} disabled={busy}
              onChange={(event) => setCode(onlyDigits(event.target.value, 8))} />
          </label>
          {resetting && <NewPinFields pin={pin} pin2={pin2} onPin={setPin} onPin2={setPin2} disabled={busy} />}
        </>
      )}
      {step === 'name' && <p className="muted invite-note">Для этой почты еще нет профиля. Вернись назад и выбери «Создать аккаунт».</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {step !== 'name' && (
        <button className="btn primary" type="submit" disabled={busy || (step === 'code' && code.length !== 8)}>
          {busy ? (step === 'code' ? 'Проверяем код…' : 'Подожди…') : action}
        </button>
      )}
      {step === 'code' && (
        <button className="btn login-secondary" type="button" disabled={busy || wait > 0} onClick={() => run(send)}>
          {wait > 0 ? `Отправить снова через ${wait} с` : 'Отправить код снова'}
        </button>
      )}
    </form>
  )
}
