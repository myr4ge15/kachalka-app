import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { readFileSync } from 'node:fs'
import { WHATS_NEW } from './src/content/whatsNew.js'
import { VERSION_EPOCH, versionJson as versionInfo } from './src/lib/whatsNew.js'
import { avatarCachePattern, withBackendCsp } from './src/lib/backendOrigin.js'
import { withReportCsp } from './src/lib/errorReport.js'
import { ocrAssets } from './scripts/ocrAssets.mjs'
import { pureLibTests } from './src/test/pureTests.js'

// Версия приложения — единый источник правды package.json; показывается внизу
// «Профиля» (см. ProfileScreen). Подставляется на сборке в __APP_VERSION__,
// рантайма не трогает. Читаем через fs, а не `import … assert { type: 'json' }`:
// import-assertion удалён в Node 22+/24 и даёт deprecation-предупреждение.
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8'))

// Бета-стенд (docs/guides/бета-стенд.md, .github/workflows/beta.yml): VITE_BETA=1 собирает копию
// для проверки на своем iPhone на ОТДЕЛЬНОМ домене. Версия — с номером сборки (9.5.10-beta.42):
// каждый пуш в main дает новую версию, и плашка обновления на бете срабатывает без бампа.
// На экране «Домой» — свое имя и иконка с лентой BETA, в шапке — пометка «БЕТА» (lib/appVersion.js).
const viteEnv = (mode) => loadEnv(mode, process.cwd(), 'VITE_')
const isBeta = (mode) => viteEnv(mode).VITE_BETA === '1'
const appVersion = (mode) => (isBeta(mode) ? `${pkg.version}-beta.${viteEnv(mode).VITE_BETA_BUILD || '0'}` : pkg.version)

// «Что нового» (v6.4.0): главное из свежей записи уходит в version.json — строка новой
// версии показывает его ДО обновления. Запись не про эту версию → без заголовка.
// push: false у записи (v7.5.0) → silent, пуш «Вышла версия» не уходит (lib/whatsNew.js).

// Версия, лежащая на сервере ПРЯМО СЕЙЧАС, отдельным крошечным файлом. Нужна
// плашке обновления: она сверяет её с зашитой в сборку __APP_VERSION__ и не
// показывается, если обновляться не на что (см. lib/pwaUpdate.isRealUpdate).
// Файл сознательно исключён из precache (globIgnores ниже) и запрашивается с
// `cache:'no-store'` — иначе SW отдавал бы старую копию и проверка теряла смысл.
const versionJson = (version) => ({
  name: 'app-version-json',
  apply: 'build',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'version.json',
      // Заголовок — по записи «Что нового» релиза; версия беты — со своим суффиксом.
      source: JSON.stringify({ ...versionInfo(WHATS_NEW, pkg.version), version }),
    })
  },
})

// Адрес бэкенда на сборке (v6.16.2): VITE_SUPABASE_URL из .env или окружения CI. Это может
// быть прокси вместо *.supabase.co (supabase/proxy-deploy.md) — его origin дописывается в
// CSP index.html и в кэш аватаров, иначе браузер режет запросы к нему.
const backendUrl = (mode) => loadEnv(mode, process.cwd(), 'VITE_').VITE_SUPABASE_URL
const backendCsp = (url) => ({
  name: 'backend-csp',
  transformIndexHtml: (html) => withBackendCsp(html, url),
})

// Приемник отчетов об ошибках (VITE_HAWK_TOKEN, lib/errorReport.js): его хост — в connect-src.
const reportCsp = (token) => ({
  name: 'report-csp',
  transformIndexHtml: (html) => withReportCsp(html, token),
})

// Бета: другое имя под иконкой на iPhone (apple-mobile-web-app-title), заголовок вкладки и
// apple-touch-icon с лентой BETA. Файлы beta-*.png лежат в public/ и в основной сборке не используются.
const betaHtml = (on) => ({
  name: 'beta-html',
  transformIndexHtml: (html) => (!on ? html : html
    .replace('https://kachalka-app.ru/app/share-card.png', 'https://kachalka-beta.pages.dev/share-card.png')
    .replace('href="./apple-touch-icon.png"', 'href="./beta-apple-touch-icon.png"')
    .replace('name="apple-mobile-web-app-title" content="kachalka-app"', 'name="apple-mobile-web-app-title" content="kachalka-beta"')
    .replace('name="application-name" content="kachalka-app"', 'name="application-name" content="kachalka-beta"')
    .replace('<p class="splash-title">kachalka-app</p>', '<p class="splash-title">kachalka-beta</p>')
    .replace('<title>kachalka-app</title>', '<title>kachalka-app · бета</title>')),
})

// include — только у проектов, не у корня: с `extends: true` списки include складываются, и корневой
// 'src/**' затягивал в lib-pure весь набор (без изоляции и почти дважды, 26.10.2026).
const ALL_TESTS = ['src/**/*.test.{js,jsx}']
const VERSION_FALLBACK_TEST = 'src/lib/appVersion.fallback.test.js'
const testProjects = (pure) => [
  { extends: true, test: { name: 'lib-pure', include: pure.filter((file) => file !== VERSION_FALLBACK_TEST), isolate: false } },
  { extends: true, test: { name: 'isolated', include: ALL_TESTS, exclude: [...pure, VERSION_FALLBACK_TEST] } },
  {
    extends: true,
    define: { __APP_VERSION__: 'undefined' },
    test: { name: 'version-fallback', include: [VERSION_FALLBACK_TEST] },
  },
]

// VITE_APP_BASE=/ for the custom domain; keep the existing Pages path by default.
export default defineConfig(({ mode }) => ({
  base: loadEnv(mode, process.cwd(), 'VITE_').VITE_APP_BASE || '/kachalka-app/',
  define: {
    __APP_VERSION__: JSON.stringify(appVersion(mode)),
    // Тот же публичный PNG нужен кнопке как File прямо в пользовательском жесте Safari.
    'import.meta.env.INVITE_CARD_BASE64': JSON.stringify(readFileSync(new URL('./public/share-card.png', import.meta.url), 'base64')),
  },
  // Тест-сьют (Vitest). ДЕФОЛТ окружения — node: чистый слой src/lib и src/db
  // (без UI) гоняется быстро и без DOM, как раньше. Компонентные тесты (RTL)
  // опт-инят в jsdom пофайловым докблоком `// @vitest-environment jsdom` —
  // так node-сьют (55 файлов) не платит за DOM. setupFiles грузит jest-dom
  // матчеры ТОЛЬКО в jsdom (guard внутри). Vitest сам подхватывает этот конфиг,
  // значит тесты видят тот же define __APP_VERSION__, что и сборка.
  // См. docs/plans/PLAN-tests.md.
  test: {
    environment: 'node',
    setupFiles: ['./src/test/setup.js'],
    // Два проекта (26.10.2026): чистые тесты src/lib — без изоляции, одним процессом на поток
    // (старт процесса ~0,6 с был дороже самих тестов); остальное — как раньше, процесс на файл.
    // Кто чистый, решает содержимое файла — src/test/pureTests.js.
    projects: mode === 'test' ? testProjects(pureLibTests(process.cwd())) : undefined,
    // Покрытие (19.10.2026) — только по флагу --coverage: в CI его снимает одна нога
    // задачи unit (Москва), отчет — артефакт `coverage`, итог — аннотацией прогона.
    // main.jsx — только склейка запуска (логика сплэша — lib/splashBoot.js), его грузит
    // каждый e2e; content/ — тексты. Пороги — храповик (AGENTS.md, DoD п. 2): «факт минус
    // 1–2 пункта», вниз; только поднимаем. 29.10.2026 (прогон c133ba3): строки 96,7,
    // операторы 93,4, функции 93,0, ветки 85,6; lib — 97,7/95,1/96,1/88,2.
    // История — docs/reviews/ПОКРЫТИЕ-ТЕСТАМИ-2026-10-19.md, разделы 7–9.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{js,jsx}'],
      exclude: ['src/**/*.test.{js,jsx}', 'src/test/**', 'src/content/**', 'src/main.jsx'],
      reporter: ['text-summary', 'json-summary', 'html'],
      reportsDirectory: 'coverage',
      thresholds: {
        lines: 96,
        statements: 93,
        functions: 93,
        branches: 85,
        'src/lib/**': { lines: 96, statements: 93, functions: 94, branches: 86 },
      },
    },
  },
  plugins: [
    react(),
    ocrAssets(),
    versionJson(appVersion(mode)),
    backendCsp(backendUrl(mode)),
    reportCsp(viteEnv(mode).VITE_HAWK_TOKEN),
    betaHtml(isBeta(mode)),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['favicon.svg'],
      // heic2any (~1.35 МБ) грузится лениво и только онлайн (конверсия HEIC при
      // выборе аватара) — из precache его исключаем, иначе SW тянул бы его всем
      // на установке. На лету подгрузится при необходимости.
      workbox: {
        // Шрифты входят в установку PWA, включая кириллицу и все начертания.
        globPatterns: ['**/*.{js,wasm,css,html,woff2,ttf}'],
        // version.json — «какая версия на сервере сейчас». В precache ему нельзя:
        // закэшированный файл всегда показывал бы версию установленной сборки.
        globIgnores: ['**/heic2any-*.js', 'version.json', '**/ocr/**'],
        // Веб-пуши (v6.6.0): обработчики push/notificationclick — отдельным файлом
        // из public/, Workbox подключает его в начало сгенерированного sw.js. Так
        // остальная логика SW (precache, плашка обновления, кэш аватаров) не меняется.
        // ?v=<версия> (v8.9.5): по умолчанию (updateViaCache: 'imports') браузер при обновлении SW
        // перепроверяет только sw.js, а файл из importScripts может взять из HTTP-кэша (Pages — 10 мин).
        // Так на iPhone жил старый push-sw.js, и правки перехода по пушу 8.9.2–8.9.4 не доходили.
        importScripts: [`push-sw.js?e=${VERSION_EPOCH}&v=${appVersion(mode)}`],
        // Активированный (после SKIP_WAITING) SW сразу берёт под контроль уже
        // открытые НЕконтролируемые вкладки. Без этого на десктопе первая сессия
        // часто идёт без контроллера → skipWaiting активирует новый SW, но он не
        // «захватывает» страницу, controllerchange не срабатывает и кнопка
        // «Обновить» не перезагружает (нужен был Ctrl+Shift+R). В prompt-режиме
        // claim происходит только ПОСЛЕ явного skipWaiting по нажатию — фоновой
        // подмены версии без спроса нет.
        clientsClaim: true,
        // Аватары лежат в Supabase Storage (кросс-домен, не в precache) — без
        // рантайм-кэша в офлайне они не грузились. CacheFirst: один раз увиденная
        // картинка отдаётся из кэша и работает в авиарежиме. URL меняется при
        // замене (?v=<ts>), так что CacheFirst не залипает на старой версии.
        // ВАЖНО: паттерн заякорен на НАЧАЛО полного URL (включая origin). Для
        // кросс-доменных запросов Workbox матчит RegExp только если он совпадает
        // с началом URL (result.index === 0) — защита от случайных матчей. Прежний
        // паттерн /\/storage\/…\/avatars\// совпадал в СЕРЕДИНЕ (после
        // https://<ref>.supabase.co) → для кросс-домена игнорировался, аватары
        // никогда не кэшировались (онлайн — грузились заново, офлайн — серый кружок).
        // Шаблон собирает lib/backendOrigin.js: *.supabase.co + прокси, если он задан.
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.includes('/ocr/'),
            handler: 'CacheFirst',
            options: { cacheName: 'exercise-ocr-v1', expiration: { maxEntries: 12, maxAgeSeconds: 60 * 60 * 24 * 90 }, cacheableResponse: { statuses: [200] } },
          },
          // Кадры подсказок по технике (v8.0.0): не в precache (globPatterns их не
          // берет — svg), грузятся при открытии подсказки и дальше живут в кэше.
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.includes('/technique/'),
            handler: 'CacheFirst',
            options: { cacheName: 'exercise-technique-v1', expiration: { maxEntries: 80, maxAgeSeconds: 60 * 60 * 24 * 180 }, cacheableResponse: { statuses: [200] } },
          },
          ...(isBeta(mode) ? [] : [{
            urlPattern: avatarCachePattern(backendUrl(mode)),
            handler: 'CacheFirst',
            options: {
              cacheName: 'avatars',
              expiration: { maxEntries: 50, maxAgeSeconds: 60 * 60 * 24 * 30 },
              cacheableResponse: { statuses: [0, 200] },
            },
          }]),
        ],
      },
      manifest: {
        name: isBeta(mode) ? 'kachalka-app (бета)' : 'kachalka-app',
        short_name: isBeta(mode) ? 'kachalka-beta' : 'kachalka-app',
        description: 'Strength training tracker',
        lang: 'ru',
        theme_color: '#111827',
        background_color: '#111827',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '.',
        scope: '.',
        icons: [
          { src: (isBeta(mode) ? 'beta-' : '') + 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: (isBeta(mode) ? 'beta-' : '') + 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: (isBeta(mode) ? 'beta-' : '') + 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ]
      }
    })
  ],
  build: {
    // heic2any (~1.35 МБ) — заведомо крупный чанк, но грузится лениво и только
    // онлайн (конверсия HEIC-аватара) и исключён из precache → на старт приложения
    // его размер не влияет. Поднимаем порог предупреждения чуть выше этого чанка,
    // чтобы не заглушать сигнал о реально раздувшихся чанках приложения.
    chunkSizeWarningLimit: 1400,
    // Source maps — только когда CI собирается их загружать в Hawk (HAWK_SOURCEMAPS=1,
    // scripts/upload-sourcemaps.mjs). 'hidden': файлы .map есть, ссылки на них из кода нет;
    // перед публикацией workflow удаляет их из dist — на сайт они не попадают.
    sourcemap: process.env.HAWK_SOURCEMAPS === '1' ? 'hidden' : false,
    rollupOptions: {
      output: {
        // Общий чанк без собственной точки входа Rollup называет по первому попавшемуся
        // модулю («Skeleton-*.js» на 127 kB со всей общей логикой экранов) — при разборе
        // бандла это сбивает с толку. Такие чанки помечаем префиксом shared- (имя
        // первого модуля оставляем подсказкой, иначе мелкие общие чанки неразличимы).
        chunkFileNames(chunk) {
          const manual = ['charts', 'supabase', 'react-vendor']
          return chunk.facadeModuleId || manual.includes(chunk.name)
            ? 'assets/[name]-[hash].js'
            : 'assets/shared-[name]-[hash].js'
        },
        // Делим вендоров на отдельные кэшируемые чанки, чтобы ни один кусок не
        // превышал лимит и обновление приложения не инвалидировало react/supabase.
        // recharts (только в «Прогрессе») вынесен в свой чанк и грузится лениво.
        manualChunks(id) {
          if (!id.includes('node_modules')) return
          if (id.includes('recharts') || id.includes('d3-') || id.includes('victory-vendor')) return 'charts'
          if (id.includes('@supabase')) return 'supabase'
          if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/scheduler/')) return 'react-vendor'
        }
      }
    }
  }
}))
