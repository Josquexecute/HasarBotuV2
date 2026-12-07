export function labelKey(value: string): string {
  return value.normalize('NFC').toLocaleLowerCase('tr-TR').replace(/ı/gu, 'i')
    .normalize('NFD').replace(/\p{M}/gu, '').trim().replace(/\s+/gu, ' ')
}

export function isIsoDay(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/u.test(value)
    && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value
}
