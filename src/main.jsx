import { releaseKey } from './lib/whatsNew.js'
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import ErrorBoundary from './components/app/ErrorBoundary.jsx'
import UpdatePrompt from './components/app/UpdatePrompt.jsx'
import { storageGet } from './lib/safeStorage.js'
import { readStoredUserId } from './lib/sessionProfile.js'
import { onAppReady } from './lib/splash.js'
import { runLaunchUpdate, TRIED_KEY } from './lib/launchUpdate.js'
import { startSplash } from './lib/splashBoot.js'
import { startPushListener } from './lib/pushIntent.js'
import { resetFromUrl } from './lib/recovery.js'
import { initErrorReporter } from './lib/errorReporter.js'
import './index.css'

// Отчеты об ошибках (lib/errorReport.js): только при заданном VITE_HAWK_TOKEN, иначе пустышка.
initErrorReporter({ token: import.meta.env.VITE_HAWK_TOKEN, release: releaseKey({ version: __APP_VERSION__ }) })

// Только бета: проверка, что стек в Sentry читается (source maps). В консоли беты: __throwTestError().
// Ошибка бросается из кода приложения (а не из консоли), поэтому кадр ссылается на собранный файл.
if (__APP_VERSION__.includes('-beta')) {
  window.caches?.delete('avatars').catch(() => {})
  window.__throwTestError = () => setTimeout(function throwTestError() { throw new Error('тест source maps') })
}

// Сохраненный выбор позволяет заранее загрузить только код Главной.
if (readStoredUserId(storageGet('localStorage', 'gym_app_user'))) {
  import('./screens/HomeScreen.jsx').catch(() => {})
}
// Нажатие на пуш (v8.9.3): слушаем service worker ДО рендера React — при запуске нажатием
// сообщение приходит рано, и без этого терялось (lib/pushIntent.js).
startPushListener()
// ===================================================

const recoveringPin = Boolean(resetFromUrl(window.location.href))
ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
    <UpdatePrompt />
  </React.StrictMode>
)

// Сплэш холодного старта и обновление при запуске (lib/splashBoot.js, lib/launchUpdate.js).
const splash = document.getElementById('splash')
startSplash({
  splash,
  reduce: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  installedVersion: [__APP_VERSION__, releaseKey({ version: __APP_VERSION__ })].includes(storageGet('sessionStorage', TRIED_KEY)),
  onReady: onAppReady,
  runUpdate: (ui) => recoveringPin ? 'skip' : runLaunchUpdate({
    versionUrl: `${import.meta.env.BASE_URL}version.json`,
    currentVersion: __APP_VERSION__,
    ui,
  }),
})
