import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { assertTestDatabaseUrl, createDatabasePool, runMigrations, uuidv7 } from '@hasarbotu/database'
import { buildApp, hashPassword } from '../services/api/dist/index.js'

const config = assertTestDatabaseUrl(process.env.TEST_DATABASE_URL)
const pool = createDatabasePool({ config })
const api = buildApp({ loggerEnabled: false, auth: { pool,cookieSecure: false } })
const email = uuidv7()+'@example.test', password = 'synthetic-diagnostics-pilot'
const org = uuidv7(), user = uuidv7()
let electron
try {
  await runMigrations({ databaseUrl: config.url,quiet: true })
  await pool.query('INSERT INTO organizations(id,code,name) VALUES($1,$1::uuid::text,$1::uuid::text)',[org])
  await pool.query('INSERT INTO users(id,organization_id,email,display_name,password_hash) VALUES($1,$2,$3,$4,$5)',
    [user,org,email,'Tanılama pilotu',await hashPassword(password)])
  await pool.query("INSERT INTO user_roles(user_id,role_id) SELECT $1,id FROM roles WHERE code='admin'",[user])
  const apiOrigin = await api.listen({ host: '127.0.0.1',port: 0 })
  const root = resolve('.local','diagnostics-pilot')
  await mkdir(root,{ recursive: true })
  const profile = await mkdtemp(join(root,'profile-'))
  const env = { ...process.env,HASARBOTU_API_ORIGIN: apiOrigin,HASARBOTU_ASSET_ROOT: resolve('dist') }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.TEST_DATABASE_URL
  const launch = () => _electron.launch({
    executablePath: createRequire(import.meta.url)('electron'),
    args: [resolve('apps/desktop'),'--user-data-dir='+profile],env,
  })
  async function workspace(application) {
    const findMain = () => application.windows().find(page => /^http:\/\/127\.0\.0\.1:\d+\/$/u.test(page.url()))
    await expect.poll(() => Boolean(findMain()),{ timeout: 15000 }).toBe(true)
    const home = findMain()
    home.setDefaultTimeout(15000)
    const report = home.getByRole('button',{ name: 'Hata Bildir',exact: true })
    const login = home.getByRole('button',{ name: 'Giriş Yap', exact: true })
    await expect(report.or(login)).toBeVisible({ timeout: 15000 })
    if (await login.isVisible()) {
      await home.getByLabel('E-posta',{ exact: true }).fill(email)
      await home.getByLabel('Parola',{ exact: true }).fill(password)
      await login.click()
    }
    await expect(report).toBeVisible()
    return { home,report }
  }

  electron = await launch()
  const { home,report } = await workspace(electron)
  const owner = org+':'+user
  const data = await home.evaluate(async () => window.hasarbotuDiagnostics.snapshot())
  assert.equal(data.os,'win32')
  assert.match(data.runningVersion,/^0\.1\.116$/u)
  await report.click()
  await home.getByRole('button',{ name: 'Ekran görüntüsü al' }).click()
  const checkbox = home.getByRole('checkbox',{ name: /Önizlemeyi kontrol ettim/u })
  await expect(checkbox).toBeVisible()
  await expect(home.getByRole('button',{ name: 'Teknik raporu gönder' })).toBeDisabled()
  await checkbox.check()
  const submission = home.waitForResponse(response => response.url().endsWith('/diagnostics/reports') && response.request().method() === 'POST')
  await home.getByRole('button',{ name: 'Teknik raporu gönder' }).click()
  const saved = await submission
  assert.equal(saved.status(),200)
  const payload = await saved.json()
  assert.equal(payload.screenshotSaved,true)
  await expect(home.getByText('Takip numarası '+payload.id,{ exact: true })).toBeVisible()
  await home.keyboard.press('Escape')
  await home.goto(new URL('/yonetim',home.url()).href)
  await expect.poll(async () => (await pool.query(
    'SELECT count(*)::int AS count FROM diagnostic_clients WHERE organization_id=$1 AND id=$2',[org,data.id],
  )).rows[0].count,{ timeout: 10000 }).toBe(1)
  await home.getByRole('button',{ name: 'Sistem Yönetimi' }).click()
  await expect(home.getByText(data.computer+' · win32',{ exact: true })).toBeVisible({ timeout: 10000 })
  await home.getByRole('button',{ name: 'Hata Merkezi' }).click()
  await home.getByRole('button',{ name: payload.id }).click()
  await expect(home.getByRole('button',{ name: 'Codex JSON',exact: true })).toBeVisible()
  await home.getByRole('button',{ name: 'Sunucu Sağlığı' }).click()
  await expect(home.getByText('Erişilebilir',{ exact: true })).toBeVisible()
  await home.evaluate(value => window.hasarbotuDiagnostics.login(value),owner)
  await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/yonetim'))?.webContents.forcefullyCrashRenderer())
  await electron.close()
  electron = await launch()
  const reopened = await workspace(electron)
  const identity = await reopened.home.evaluate(async () => (await window.hasarbotuDiagnostics.snapshot()).id)
  assert.equal(identity,data.id)
  await expect.poll(async () => (await pool.query(
    "SELECT count(*)::int AS count FROM diagnostic_reports WHERE organization_id=$1 AND category='crash'",[org],
  )).rows[0].count,{ timeout: 15000 }).toBe(1)
  console.log(JSON.stringify({ status: 'PASS', platform: process.platform, heartbeat: true, screenshot: true, crashAfterRestart: true, adminPanels: true }))
} finally {
  await electron?.close()
  await api.close()
  await pool.end()
}
