// ============================================================================
// Playwright — один smoke-e2e поверх реального приложения (см. e2e/smoke.spec.js).
//
// Зачем: юниты покрывают чистый слой, RTL — отдельные компоненты, но сквозной
// путь «вход → запись тренировки → она на месте после перезагрузки» не проверял
// никто, а ломается он целиком (Dexie/персональная база/маршрутизация экранов).
//
// Особенности:
//  • dev-сервер, а не превью сборки: тест грузит модуль-сид `src/test/e2eSeed.js`
//    динамическим import() прямо у Vite (в прод-бандл сид не попадает);
//  • base '/kachalka-app/' из vite.config.js → он же в baseURL и в url;
//  • ключи Supabase подставляем фиктивные: без них App показывает экран «Нужна
//    настройка» вместо входа. Реальной сети тест не касается (см. spec).
//    process.env перебивает локальный .env — прогон одинаков на машине и в CI.
//  • мобильный вьюпорт: WorkoutScreen смонтирован внутри HistoryScreen, и на
//    десктопе это master-detail — мобильная раскладка проще и ближе к боевому
//    сценарию «телефон в зале».
// ============================================================================
import { defineConfig, devices } from '@playwright/test'

const PORT = process.env.BROWSERSTACK_PREFLIGHT === '1' ? 5184 : 5174
const BASE = `http://127.0.0.1:${PORT}/kachalka-app/`
const PWA_BASE = 'http://127.0.0.1:5175/kachalka-app/'
const PWA_SPEC = /pwa-production\.spec\.js$/
const E2E_ENV = {
  VITE_SUPABASE_URL: 'https://e2e-offline.supabase.co',
  VITE_SUPABASE_KEY: 'sb_publishable_e2e_offline',
}

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  expect: { timeout: 7_000 },
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  // Два потока в CI (26.10.2026): спеков стало 22, по одному шли 2 мин 40 с — самая долгая задача
  // Tests. Друг другу они не мешают: у каждого теста свой контекст браузера (своя IndexedDB и
  // localStorage) и свой сид; общий только dev-сервер. Файлы раздаются потокам целиком
  // (fullyParallel: false), порядок внутри файла прежний. Локально — один поток, машину не грузим.
  workers: process.env.CI ? 2 : 1,
  // github — падения аннотациями на прогоне (видны в сводке Actions без скачивания отчета).
  reporter: process.env.CI ? [['list'], ['github'], ['html', { open: 'never' }]] : [['list']],

  use: {
    baseURL: BASE,
    viewport: { width: 390, height: 844 },
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
  },

  projects: [
    { name: 'chromium', testIgnore: PWA_SPEC, use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 } } },
    ...(process.env.BROWSERSTACK_PREFLIGHT === '1' ? [{
      name: 'android-preflight', testMatch: /exercise-reorder\.spec\.js$/,
      use: { channel: 'chrome', trace: 'off', video: 'off' },
    }] : []),
    ...(process.env.BROWSERSTACK_ANDROID === '1' ? [{
      name: 'android-cloud', timeout: 180_000, expect: { timeout: 15_000 },
      testMatch: /exercise-reorder\.spec\.js$/, use: { trace: 'off', video: 'off' },
    }] : []),
    ...(process.env.E2E_PWA ? [{ name: 'pwa', testMatch: PWA_SPEC, retries: 0, timeout: 90_000 }] : []),
    // Smoke в WebKit (19.10.2026, задача e2e-webkit в test.yml): только по E2E_WEBKIT=1 —
    // обычный прогон и локальный запуск остаются на одном Chromium.
    // Длинному smoke в WebKit нужен запас на медленный CI, включая перезагрузку.
    ...(process.env.E2E_WEBKIT
      ? [{ name: 'webkit', timeout: 60_000, testMatch: /(?:smoke|forgot-pin)\.spec\.js$/, use: { ...devices['iPhone 13'], defaultBrowserType: 'webkit' } }]
      : []),
  ],

  webServer: [{
    // --host 127.0.0.1 обязателен: по умолчанию vite слушает `localhost`, который
    // на Windows резолвится в ::1 (IPv6), а Playwright опрашивает url по 127.0.0.1 —
    // соединения нет и прогон падает с «Timed out waiting from config.webServer».
    command: `node node_modules/vite/bin/vite.js --port ${PORT} --strictPort --host 127.0.0.1`,
    cwd: process.env.GITHUB_WORKSPACE,
    url: BASE,
    reuseExistingServer: !process.env.CI,
    // Логи vite не прячем: если сервер не поднялся (занятый порт, ошибка конфига),
    // причина видна сразу, а не как голый таймаут.
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 120_000,
    env: E2E_ENV,
  }, ...(process.env.E2E_PWA ? [{
    command: 'node e2e/pwa-server.mjs',
    url: PWA_BASE,
    timeout: 180_000,
    env: E2E_ENV,
  }] : [])],
})
