import { useEffect, useRef, useState } from 'react'
import { requestPinReset, resetPinByTelegram, resetPinByCode, createRecoveryCode, LoginError } from '../../lib/auth.js'
import { normalizeLogin } from '../../lib/login.js'
import { recoveryCodeLooksValid, resetErrorText } from '../../lib/recovery.js'
import NewPinFields, { newPinProblem } from './NewPinFields.jsx'
import RecoveryCodeView from './RecoveryCodeView.jsx'
import BusyText from '../ui/BusyText.jsx'
import BackButton from '../ui/BackButton.jsx'

function errText(e) {
  if (e instanceof LoginError && e.code === 'locked' && e.retryAfter) {
    return `Слишком много попыток. Попробуй через ${Math.ceil(e.retryAfter / 60)} мин.`
  }
  return resetErrorText(e instanceof LoginError ? e.code : 'server')
}

//   • Telegram — бот присылает одноразовый код (если Telegram привязан в Профиле).
//     Ответ один и тот же при любом логине: по экрану не выяснить, есть ли учетка;
//   • код восстановления — логин + код + новый PIN → сразу вход; старый код гаснет,
//     поэтому тут же выдаем новый (показываем один раз, потом — в приложение).
// Только онлайн. Пропсы: initialLogin, onBack(), onLogin(user).
export default function ForgotPin({ initialLogin = '', onBack, onLogin }) {
  const [way, setWay] = useState('tg')
  const [login, setLogin] = useState(initialLogin)
  const [request, setRequest] = useState(null)
  const [otp, setOtp] = useState('')
  const [retryAt, setRetryAt] = useState(0)
  const [seconds, setSeconds] = useState(0)
  const telegram = way === 'sent'
  const [code, setCode] = useState('')
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [fresh, setFresh] = useState(null) // { user, code }
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  useEffect(() => {
    if (!retryAt) return
    const timer = setInterval(() => {
      const left = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000))
      setSeconds(left)
      if (!left) clearInterval(timer)
    }, 1000)
    return () => clearInterval(timer)
  }, [retryAt])

  function changeWay(next) {
    setWay(next)
    setError('')
    setPin('')
    setPin2('')
    setCode('')
    setOtp('')
  }

  function edit(setter) { return (v) => { setter(v); setError('') } }

  async function sendCode(e) {
    e.preventDefault()
    if (busy) return
    if (!normalizeLogin(login)) { setError('Напиши логин.'); return }
    if (!navigator.onLine) { setError(resetErrorText('network')); return }
    setBusy(true); setError('')
    try {
      const id = await requestPinReset(normalizeLogin(login))
      if (!alive.current) return
      setRequest({ id, login: normalizeLogin(login) })
      setOtp('')
      setRetryAt(Date.now() + 60000)
      setSeconds(60)
      setWay('sent')
    } catch (err) {
      if (alive.current) setError(errText(err))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  async function byCode(e) {
    e.preventDefault()
    if (busy) return
    if (!normalizeLogin(login)) { setError('Напиши логин.'); return }
    if (telegram && !/^\d{6}$/.test(otp)) { setError('Введи 6 цифр из Telegram.'); return }
    if (!telegram && !recoveryCodeLooksValid(code)) { setError('Код — 16 знаков, как его выдали: XXXX-XXXX-XXXX-XXXX.'); return }
    const p = newPinProblem(pin, pin2)
    if (p) { setError(p); return }
    if (!navigator.onLine) { setError(resetErrorText('network')); return }
    setBusy(true); setError('')
    let user
    try {
      if (telegram) {
        user = await resetPinByTelegram(request.id, otp, pin)
        if (alive.current) await finish(user)
        return
      }
      user = await resetPinByCode(normalizeLogin(login), code, pin)
    } catch (err) {
      if (alive.current) {
        if (err?.code === 'reset_login_failed') setWay('login-failed')
        setError(telegram && err?.code === 'invalid'
          ? 'Код не подошел или истек. Проверь последнее сообщение или запроси новый код.'
          : errText(err))
        setBusy(false)
      }
      return
    }
    // Старый код погашен — выдаем новый. Не вышло — не страшно: выпустит в Профиле.
    let next = null
    try { next = await createRecoveryCode(user.id) } catch { /* позже в Профиле */ }
    if (!alive.current) return
    if (next) { setFresh({ user, code: next }); setWay('new-code'); setBusy(false) } else await finish(user)
  }

  async function finish(user) {
    try { await onLogin(user) } catch { if (alive.current) setWay('login-failed') }
  }

  const header = (
    <div className="login-form-head">
      {way !== 'new-code' && <BackButton label="Назад к входу" disabled={busy && way !== 'login-failed'} onClick={onBack} />}
      <h1 className="title">Забыл PIN</h1>
    </div>
  )
  if (way === 'login-failed') return <>
    {header}
    <p role="alert">{resetErrorText('reset_login_failed')}</p>
  </>

  if (way === 'new-code' && fresh) {
    return (
      <>
        {header}
        <p className="invite-lead">PIN сменен. Старый код больше не действует — вот новый.</p>
        <RecoveryCodeView code={fresh.code} doneLabel="Сохранил, войти" onDone={() => finish(fresh.user)} />
      </>
    )
  }

  const loginField = (
    <div className="field">
      <label className="field-lab" htmlFor="forgot-login">Логин</label>
      <input id="forgot-login" className="admin-input" type="text" maxLength={20} autoComplete="username"
        autoCapitalize="none" autoCorrect="off" spellCheck={false}
        value={login} disabled={busy} onChange={(e) => edit(setLogin)(e.target.value)} />
    </div>
  )

  const backup = (
    <button type="button" className="btn ghost" disabled={busy} onClick={() => changeWay('code')}>
      Использовать резервный код
    </button>
  )

  if (telegram || way === 'code') {
    return (
      <form className="invite-form forgot-form" onSubmit={byCode} data-pin-recovery noValidate>
        {header}
        {telegram ? (
          <>
            <p className="invite-lead" role="status">Если к логину {login.trim()} привязан Telegram, бот пришлет код. Он действует 10 минут.</p>
            <label className="field">
              <span className="field-lab">Код из Telegram</span>
              <input className="admin-input" type="text" inputMode="numeric" autoComplete="one-time-code"
                placeholder="6 цифр" value={otp} disabled={busy}
                onChange={(e) => edit(setOtp)(e.target.value.replace(/\D/g, '').slice(0, 6))} />
            </label>
          </>
        ) : (
          <>
            <p className="invite-lead">Резервный код</p>
            {loginField}
            <div className="field">
              <label className="field-lab" htmlFor="forgot-code">Код восстановления</label>
              <input id="forgot-code" className="admin-input recovery-code-input" type="text" maxLength={24}
                autoComplete="one-time-code" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
                placeholder="XXXX-XXXX-XXXX-XXXX"
                value={code} disabled={busy} onChange={(e) => edit(setCode)(e.target.value)} />
            </div>
          </>
        )}
        <NewPinFields pin={pin} pin2={pin2} onPin={edit(setPin)} onPin2={edit(setPin2)} disabled={busy} />
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn primary" type="submit" disabled={busy}>{busy ? 'Проверяю…' : 'Сменить PIN и войти'}</button>
        {telegram ? (
          <>
            <button type="button" className="btn ghost" disabled={busy || seconds > 0} onClick={sendCode}>
              {seconds ? `Отправить снова через ${seconds} с` : 'Отправить код снова'}
            </button>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => changeWay('tg')}>Изменить логин</button>
            {backup}
          </>
        ) : (
          <button type="button" className="btn ghost" disabled={busy} onClick={() => changeWay('tg')}>Через Telegram</button>
        )}
      </form>
    )
  }

  return (
    <form className="invite-form forgot-form" onSubmit={sendCode} noValidate>
      {header}
      <p className="invite-lead">Введи логин, чтобы получить 6 цифр в Telegram. Вернись сюда и задай новый PIN.</p>
      {loginField}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="btn primary" type="submit" disabled={busy}>{busy ? <BusyText>Отправляю</BusyText> : 'Получить код в Telegram'}</button>
      {request && request.login === normalizeLogin(login) && (
        <button type="button" className="btn ghost" disabled={busy} onClick={() => changeWay('sent')}>Уже есть код из Telegram</button>
      )}
      {backup}
      <p className="muted invite-note">Если восстановить доступ не получается, попроси админа сбросить PIN.</p>
    </form>
  )
}
