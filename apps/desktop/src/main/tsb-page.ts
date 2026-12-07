import type { CaseResearchTsbQuery } from '@hasarbotu/contracts'

// Runs inside the public TSB page. Do not include any case identifiers or local document values.
export async function readTsbPage(query: CaseResearchTsbQuery) {
  const historical = query.period.kind === 'historical'
  const date = query.period.kind === 'historical' ? query.period.day.split('-').reverse().join('.') : ''
  const wait = <T>(read: () => T | undefined) => new Promise<T>((resolve, reject) => {
    const observer = new MutationObserver(check)
    const timer = setTimeout(() => { observer.disconnect(); reject(new Error('tsb_page_unverified')) }, 8000)
    function check() {
      const value = read()
      if (value === undefined) return
      observer.disconnect()
      clearTimeout(timer)
      resolve(value)
    }
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
    check()
  })
  document.querySelector<HTMLElement>('.cookie-success')?.click()
  const linkId = historical ? '#archiveFile' : '#InsuranceExcelFile'
  let publishedOn: string | undefined
  if (historical) {
    const input = document.querySelector<HTMLInputElement>('#txtUploadDate')
    if (!input) throw new Error('tsb_date_control_missing')
    input.value = date
    input.dispatchEvent(new Event('change', { bubbles: true }))
    publishedOn = await wait(() => {
      const link = document.querySelector<HTMLAnchorElement>(linkId)
      const match = /\b(\d{2})\.(\d{2})\.(\d{4})\b/u.exec(link?.innerText ?? '')
      if (link?.getAttribute('href')?.startsWith('/content/') && match) return [match[3], match[2], match[1]].join('-')
    })
  }
  const ids = historical ? ['#ddVehicleYear', '#ddVehicleBrand', '#ddVehicleModel']
    : ['#dropDownVehicleYear', '#dropDownVehicleBrand', '#dropDownVehicleModel']
  const normalize = (text: string) => text.normalize('NFKC').toLocaleUpperCase('tr-TR').trim().replace(/\s+/gu, ' ')
  const typeKey = (text: string) => normalize(text).replace(/[()]/gu, ' ').replace(/\s+/gu, ' ').trim()
  const labels = [String(query.vehicle.modelYear), query.vehicle.brand, query.vehicle.type]
  for (const [index, id] of ids.entries()) {
    const collect = () => Array.from(document.querySelector<HTMLSelectElement>(id)?.options ?? [])
      .filter(item => item.value && item.value !== '0')
      .filter(item => index === 2 ? typeKey(item.textContent ?? '') === typeKey(labels[index]!)
        : normalize(item.textContent ?? '') === normalize(labels[index]!))
    const choices = await wait(() => {
      const items = collect()
      return items.length ? items : undefined
    }).catch(() => [])
    const option = index === 2 && query.optionId
      ? choices.filter(item => item.value === query.optionId)
      : choices
    if (index === 2 && option.length > 1) {
      const candidates = option.slice(0, 20).flatMap(item => /^[0-9]+(?:[-|][0-9]+)*$/u.test(item.value) && item.value.length <= 48
        ? [{ id: item.value, label: (item.textContent ?? '').trim().slice(0, 120) }] : [])
      if (new Set(candidates.map(candidate => candidate.id)).size > 1) return { candidates }
    }
    if (option.length !== 1) return { unavailable: index === 0 ? 'modelYear' : index === 1 ? 'brand' : 'type' } as const
    const select = document.querySelector<HTMLSelectElement>(id)!
    select.value = option[0]!.value
    if (index === 2) labels[2] = (option[0]!.textContent ?? '').trim()
    select.dispatchEvent(new Event('change', { bubbles: true }))
  }
  if (!historical) document.querySelector<HTMLElement>('#btnShow')?.click()
  const result = await wait(() => {
    const nodes = document.querySelectorAll<HTMLElement>('#InsuranceDataBody .kasko_amount_price')
    const code = (historical ? document.querySelector<HTMLElement>('#vehicleCode') : nodes[0])?.innerText.trim()
    const price = (historical ? document.querySelector<HTMLElement>('#insuranceAmount') : nodes[1])?.innerText.trim()
    const link = document.querySelector<HTMLAnchorElement>(linkId)
    const match = /^₺\s*((?:\d{1,3}(?:\.\d{3})+)|\d+),(\d{2})$/u.exec(price ?? '')
    const amountKurus = match ? Number(match[1]!.replaceAll('.', '') + match[2]) : 0
    if (!code || !/^\d+-\d+$/u.test(code) || !Number.isSafeInteger(amountKurus) || amountKurus <= 0 || !link?.href) return
    return { code, amountKurus, url: link.href }
  })
  if ((query.vehicle.code && result.code !== query.vehicle.code) || (historical && document.querySelector<HTMLInputElement>('#txtUploadDate')?.value !== date)
    || ids.some((id, index) => normalize(document.querySelector(id + ' option:checked')?.textContent ?? '') !== normalize(labels[index]!))) {
    throw new Error('tsb_vehicle_mismatch')
  }
  const container = document.querySelector(ids[0]!)
  container?.scrollIntoView({ block: 'center' })
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  const evidence = [...ids, linkId, historical ? '#txtUploadDate' : '#InsuranceDataBody',
    ...(historical ? ['#vehicleCode', '#insuranceAmount'] : [])]
  if (evidence.some(id => {
    const box = document.querySelector(id)?.getBoundingClientRect()
    return !box || box.width <= 0 || box.height <= 0 || box.top < 0 || box.bottom > innerHeight
      || box.left < 0 || box.right > innerWidth
  })) throw new Error('tsb_evidence_outside_screen')
  return { ...(!query.vehicle.code ? { code: result.code } : {}), amountKurus: result.amountKurus, url: result.url,
    ...(labels[2] !== query.vehicle.type ? { type: labels[2] } : {}), ...(publishedOn ? { publishedOn } : {}) }
}
