import { chromium } from 'playwright'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { runValueLossResearch } from '@hasarbotu/file-agent/value-loss-research'

const origin = 'https://www.tsb.org.tr'
const timeout = 9000

function kuruş(text) {
  const value = /^₺\s*((?:\d{1,3}(?:\.\d{3})+)|\d+),(\d{2})$/u.exec(text.trim())
  if (!value) throw Error('screen_price_invalid')
  return Number(value[1].replaceAll('.', '') + value[2])
}

async function observe(browser, vehicle, period) {
  const historical = period.kind === 'historical'
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } })
  page.setDefaultTimeout(timeout)
  let restriction
  try {
    await page.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort())
    page.on('response', r => {
      if ([401, 403, 429].includes(r.status()) && ['xhr', 'fetch', 'document'].includes(r.request().resourceType())) {
        restriction ??= { status: r.status(), retryAfter: r.headers()['retry-after'] }
      }
    })
    const response = await page.goto(origin + (historical ? '/tr/kasko-arsiv-listesi' : '/tr/kasko-deger-listesi'),
      { waitUntil: 'domcontentloaded', timeout: 15000 })
    if (!response?.ok() || new URL(page.url()).origin !== origin) throw Error('page_unavailable')
    const consent = page.locator('.cookie-success')
    if (await consent.isVisible()) await consent.click()
    let publishedOn
    const link = page.locator(historical ? '#archiveFile' : '#InsuranceExcelFile')
    if (historical) {
      const shownDay = period.day.split('-').reverse().join('.')
      const input = page.locator('#txtUploadDate')
      const archive = page.waitForResponse(r => new URL(r.url()).pathname === '/InsuranceArchive/GetUploadFile'
        && new URL(r.url()).searchParams.get('Date') === period.day, {timeout})
      const [, archiveResponse] = await Promise.all([
        input.fill(shownDay).then(() => input.dispatchEvent('change')), archive,
      ])
      if (!archiveResponse.ok()) throw Error('archive_lookup_failed')
      const data = await archiveResponse.json()
      if (!data?.Id || !data.FilePath) throw Error('archive_missing')
      await link.waitFor({ state: 'visible' })
      const label = await link.innerText()
      const printed = /\b(\d{2})\.(\d{2})\.(\d{4})\b/u.exec(label)
      if (!printed || await input.inputValue() !== shownDay || await link.getAttribute('href') !== data.FilePath) {
        throw Error('archive_period_unverified')
      }
      publishedOn = [printed[3], printed[2], printed[1]].join('-')
    }
    const ids = historical
      ? ['#ddVehicleYear', '#ddVehicleBrand', '#ddVehicleModel']
      : ['#dropDownVehicleYear', '#dropDownVehicleBrand', '#dropDownVehicleModel']
    const labels = [String(vehicle.modelYear), vehicle.brand, vehicle.type]
    for (const [index, id] of ids.entries()) {
      await page.waitForFunction(({id, label}) => Array.from(document.querySelector(id)?.options ?? [])
        .filter(option => option.textContent.trim() === label).length === 1,
      { id, label: labels[index] }, {timeout})
      await page.selectOption(id, { label: labels[index] })
    }
    if (!historical) await page.locator('#btnShow').click()
    const price = historical ? '#insuranceAmount' : '#InsuranceDataBody .kasko_amount_price'
    const code = historical ? '#vehicleCode' : '#InsuranceDataBody .kasko_amount_price'
    await page.waitForFunction(({historical, price, code}) => {
      const nodes = document.querySelectorAll(code)
      const amount = historical ? document.querySelector(price) : nodes[1]
      return /^\d+-\d+$/u.test(nodes[0]?.textContent.trim() ?? '') && /₺/u.test(amount?.textContent ?? '')
    }, {historical, price, code}, {timeout})
    const observedCode = (await page.locator(code).first().innerText()).trim()
    const amountKurus = kuruş(await (historical ? page.locator(price) : page.locator(price).nth(1)).innerText())
    if (observedCode !== vehicle.code) throw Error('screen_vehicle_code_mismatch')
    for (const [index, id] of ids.entries()) {
      const selected = await page.locator(id + ' option:checked').innerText()
      if (selected.trim() !== labels[index]) throw Error('screen_selection_changed')
    }
    if (restriction) throw Error('access_restricted')
    const href = await link.getAttribute('href')
    if (!href) throw Error('workbook_link_missing')
    const url = new URL(href, origin).href
    const screenshot = await page.screenshot({ fullPage: true, animations: 'disabled', timeout })
    const capture = { ...period, vehicle, publishedOn, observedAt: new Date().toISOString(), amountKurus, url,
      captureSha256: createHash('sha256').update(screenshot).digest('hex') }
    const result = await runValueLossResearch({ kind: 'tsb-download', vehicle, period, capture })
    if (result.status !== 'verified') return result
    return { ...result, screenshot, pageUrl: page.url() }
  } catch (error) {
    return { status: 'review', reason: restriction ? 'access_restricted' :
      (/^[a-z_]+$/u.test(error.message) ? error.message : 'screen_unverified'), restriction }
  } finally {
    await page.close()
  }
}

const [input, target] = process.argv.slice(2)
if (!input || !target) throw Error('Usage: node scripts/capture-tsb-valuation.mjs vehicle.json new-output-directory')
const { vehicle, periods } = JSON.parse(await readFile(input, 'utf8'))
if (!/^\d+-\d+$/u.test(vehicle?.code) || !Number.isInteger(vehicle.modelYear)
  || ![vehicle.brand, vehicle.type].every(v => typeof v === 'string' && v.trim() && v.length <= 180)
  || !Array.isArray(periods) || !periods.length || periods.length > 2
  || new Set(periods.map(period => period.kind)).size !== periods.length
  || !periods.every(period => period.kind === 'current' || period.kind === 'historical'
    && /^\d{4}-\d{2}-\d{2}$/u.test(period.day) && Number.isFinite(Date.parse(period.day))
    && new Date(period.day).toISOString().slice(0, 10) === period.day)) throw Error('invalid_query')
const destination = resolve(target)
const browser = await chromium.launch({ channel: 'msedge' })
try {
  for (const period of periods) {
    const capture = await observe(browser, vehicle, period)
    if (capture.status !== 'verified') {
      console.log(JSON.stringify({ period, ...capture }))
      process.exitCode = 2
      if (capture.restriction || [401, 403, 429].includes(capture.httpStatus)) break
      continue
    }
    const { workbookBytes, screenshot, ...manifest } = capture
    await mkdir(destination, { recursive: true })
    const directory = join(destination, period.kind === 'current' ? 'current' : period.day)
    await mkdir(directory)
    await writeFile(join(directory, 'workbook.' + manifest.format), workbookBytes, { flag: 'wx' })
    await writeFile(join(directory, 'tsb.png'), screenshot, { flag: 'wx' })
    await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' })
    console.log(JSON.stringify({ period, status: manifest.status, amountKurus: manifest.amountKurus, address: manifest.address }))
  }
} finally {
  await browser.close()
}
