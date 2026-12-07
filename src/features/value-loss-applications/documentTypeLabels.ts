import type { ValueLossDocumentType } from '@hasarbotu/contracts'

export const documentTypeLabels: Record<ValueLossDocumentType, string> = {
  'expert-report': 'Eksper raporu', 'application-letter': 'Başvuru dilekçesi', registration: 'Ruhsat',
  'power-of-attorney': 'Vekâletname', 'accident-report': 'Kaza tespit tutanağı', 'damage-photo': 'Hasar fotoğrafı',
  'repair-invoice': 'Onarım faturası', tsb: 'TSB kasko değeri', 'market-comparable': 'Rayiç emsali',
  'value-loss-report': 'Değer kaybı raporu', other: 'Diğer belge',
}
