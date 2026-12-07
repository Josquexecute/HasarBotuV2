// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { readTsbPage } from '../src/main/tsb-page.js'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})
const vehicle = { brand: 'TOYOTA', type: 'COROLLA DREAM', modelYear: 2022, code: '144-1282' }
const option = (id: string, title: string) => `<select id="${id}"><option value="0">Seç</option><option value="1">${title}</option></select>`
function geometry() {
  document.querySelectorAll('select').forEach(element => { element.scrollIntoView = vi.fn() })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 1, y: 1, left: 1, top: 1, right: 20, bottom: 20, width: 19, height: 19, toJSON: () => ({}),
  })
  for (const node of document.querySelectorAll<HTMLElement>('p,a')) {
    Object.defineProperty(node, 'innerText', { get: () => node.textContent })
  }
}
it('waits for a positive current price and captures canonical selected data', async () => {
  document.body.innerHTML = option('dropDownVehicleYear', '2022') + option('dropDownVehicleBrand', 'TOYOTA')
    + option('dropDownVehicleModel', 'COROLLA DREAM') + '<button id="btnShow">Göster</button>'
    + '<a id="InsuranceExcelFile" href="https://www.tsb.org.tr/content/InsuranceExcelFiles/c.xlsx">Excel</a>'
    + '<div id="InsuranceDataBody"><p class="kasko_amount_price">144-1282</p><p class="kasko_amount_price">₺0,00</p></div>'
  geometry()
  document.querySelector('#btnShow')!.addEventListener('click', () => {
    setTimeout(() => { document.querySelectorAll('p')[1]!.textContent = '₺1.721.407,00' }, 0)
  })
  expect(await readTsbPage({ vehicle: { ...vehicle, code: undefined }, period: { kind: 'current' } }))
    .toEqual({ code: '144-1282', amountKurus: 172140700, url: 'https://www.tsb.org.tr/content/InsuranceExcelFiles/c.xlsx' })
})
it('reads the archive publication date and retains the exact selected accident day', async () => {
  document.body.innerHTML = '<input id="txtUploadDate"><a id="archiveFile">Arşiv</a>'
    + option('ddVehicleYear', '2022') + option('ddVehicleBrand', 'TOYOTA') + option('ddVehicleModel', 'COROLLA DREAM')
    + '<p id="vehicleCode">144-1282</p><p id="insuranceAmount">₺1.631.315,00</p>'
  geometry()
  const date = document.querySelector<HTMLInputElement>('#txtUploadDate')!
  date.addEventListener('change', () => {
    expect(date.value).toBe('10.01.2026')
    const link = document.querySelector<HTMLAnchorElement>('#archiveFile')!
    link.setAttribute('href', '/content/InsuranceArchives/a.xls')
    link.textContent = '24.12.2025 Tarihli Arşivi İndirin'
  })
  expect(await readTsbPage({ vehicle, period: { kind: 'historical', day: '2026-01-10' } }))
    .toMatchObject({ publishedOn: '2025-12-24', amountKurus: 163131500 })
})

it('returns only equivalent full type candidates without querying a price', async () => {
  document.body.innerHTML = option('dropDownVehicleYear', '2022') + option('dropDownVehicleBrand', 'TOYOTA')
    + '<select id="dropDownVehicleModel"><option value="1">COROLLA DREAM</option>'
    + '<option value="2">COROLLA (DREAM)</option><option value="3">COROLLA DREAM X</option></select><button id="btnShow">Göster</button>'
  const show = vi.fn()
  document.querySelector('#btnShow')!.addEventListener('click', show)
  expect(await readTsbPage({ vehicle, period: { kind: 'current' } })).toEqual({
    candidates: [{ id: '1', label: 'COROLLA DREAM' }, { id: '2', label: 'COROLLA (DREAM)' }],
  })
  expect(show).not.toHaveBeenCalled()
})
