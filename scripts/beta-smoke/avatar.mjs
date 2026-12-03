// Manual smoke against the dedicated beta mailbox. Never overwrite an existing file.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { chromium, expect } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'

const ref = 'axgzbfxnpaplzahzaxvh'
const beta = 'https://kachalka-beta.pages.dev'
const api = createClient(`https://${ref}.supabase.co`, process.env.BETA_API_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
})
const storage = api.storage.from('avatars')
const exec = promisify(execFile)
async function mailbox(...args) {
  const result = await exec('python3', ['scripts/beta-smoke/mailbox.py', ...args], { timeout: 125000 })
  return result.stdout.trim()
}
function data(result) {
  if (result.error) {
    const { status, statusCode, code } = result.error
    console.error('API status:', Number(status) || 0, Number(statusCode) || 0,
      /^[A-Za-z_]{1,36}$/.test(code || '') ? code : 'unspecified')
    throw new Error('API failure')
  }
  return result.data
}

let browser
let path
let uploaded = false
let objectId
let bytes
let stage = 'login'
try {
  const email = process.env.BETA_TEST_EMAIL
  assert.ok(email && process.env.BETA_IMAP_HOST && process.env.BETA_IMAP_PASSWORD)
  const cursor = await mailbox('cursor')
  data(await api.auth.signInWithOtp({ email, options: { shouldCreateUser: false } }))
  const token = await mailbox('wait', cursor)
  const { session } = data(await api.auth.verifyOtp({ email, token, type: 'email' }))
  const id = data(await api.rpc('app_uid'))
  assert.ok(id && id === session.user.app_metadata.app_user_id)
  const row = data(await api.from('login_users').select('avatar_url').eq('id', id).single())
  assert.ok(!row.avatar_url, 'Test profile already has an avatar')

  stage = 'create test JPEG'
  browser = await chromium.launch()
  const page = await browser.newPage()
  const jpeg = await page.evaluate(color => {
    const canvas = globalThis.document.createElement('canvas')
    canvas.width = canvas.height = 16
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = color
    ctx.fillRect(0, 0, 16, 16)
    return canvas.toDataURL('image/jpeg').split(',')[1]
  }, '#' + randomBytes(3).toString('hex'))
  bytes = Buffer.from(jpeg, 'base64')
  path = id + '/avatar.jpg'
  stage = 'authenticated upload'
  objectId = data(await storage.upload(path, bytes, { contentType: 'image/jpeg', upsert: false, cacheControl: '0',
    metadata: { smoke: process.env.GITHUB_RUN_ID } })).id
  uploaded = true
  const legacy = storage.getPublicUrl(path).data.publicUrl + '?v=' + Date.now()
  stage = 'authenticated download'
  const downloaded = await storage.download(path, {}, { cache: 'no-store' })
  if (downloaded.error) {
    const endpoint = `https://${ref}.supabase.co/storage/v1/object/authenticated/avatars/${path}`
    const explicit = await fetch(endpoint, { cache: 'no-store', headers: {
      apikey: process.env.BETA_API_KEY, Authorization: 'Bearer ' + session.access_token,
    } })
    console.error('Explicit authenticated route HTTP:', explicit.status)
  }
  const blob = data(downloaded)
  console.log('JPEG bytes, sent and received:', bytes.length, blob.size)
  assert.ok(bytes.equals(Buffer.from(await blob.arrayBuffer())))
  stage = 'public URL'
  const publicRead = await fetch(legacy, { cache: 'no-store' })
  assert.ok([400, 401, 403, 404].includes(publicRead.status))

  stage = 'beta client'
  await page.addInitScript(({ beta, ref, session, id }) => {
    if (globalThis.location.origin !== beta) return
    localStorage.setItem('sb-' + ref + '-auth-token', JSON.stringify(session))
    localStorage.setItem('gym_app_user', JSON.stringify({ id, emailLogin: true }))
  }, { beta, ref, session, id })
  // Supply the old URL only to this browser. The stored profile and workouts stay intact.
  await page.route('**/rest/v1/login_users?**', async route => {
    const response = await route.fetch()
    const rows = await response.json()
    if (response.ok() && Array.isArray(rows)) {
      for (const item of rows) if (item.id === id) item.avatar_url = legacy
    }
    await route.fulfill({ response, json: rows })
  })
  await page.goto(beta)
  await expect.poll(() => page.locator('img.has-img[src^="blob:"]').evaluateAll(images =>
    images.some(img => img.complete && img.naturalWidth === 16)), { timeout: 60000 }).toBe(true)
  console.log('PASS: uploaded JPEG, authenticated download, public URL denied, beta client decoded the legacy avatar')
} catch {
  console.error('FAIL: ' + stage)
  process.exitCode = 1
} finally {
  try {
    if (uploaded) {
      const [folder, filename] = path.split('/')
      const files = data(await storage.list(folder))
      const item = files.find(entry => entry.name === filename)
      assert.ok(objectId && item?.id === objectId && item.created_at === item.updated_at,
        'File changed during smoke')
      data(await storage.remove([path]))
      assert.ok(!data(await storage.list(folder)).some(entry => entry.id === objectId))
      console.log('Removed test JPEG')
    }
  } catch {
    console.error('FAIL: test JPEG cleanup')
    process.exitCode = 1
  } finally {
    await browser?.close()
  }
}
