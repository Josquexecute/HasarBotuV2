import { describe, expect, it } from 'vitest'
import { matchSourceFolderInsurer, parseSourcePlateFolderName } from '../src/source-plate-folder.js'
describe('physical plate folder annotations', () => {
  it.each([['999SHGAA82', '999SHGAA82'], ['999SHGAA82 - 2', '999SHGAA82'], ['AB-123-CD', 'AB-123-CD']])('recognizes the complete nonstandard plate folder %s', (name, plate) => {
    expect(parseSourcePlateFolderName(name)?.plate).toBe(plate)
  })
  it.each(['34ABC123', '34 ABC 123 - 2', '34ABC123(AVUKATLI)', '34ABC123 (AVUKATLI)', '34ABC123----SİGORTA', '34ABC123 ZURICH', '34ABC123-AXA SİGORTA', '34ABC123_ALLIANZ', '34ABC123–ZURICH'])('recognizes %s without using annotations as vehicle data', name => {
    expect(parseSourcePlateFolderName(name)?.plate).toBe('34 ABC 123')
  })
  it('matches the insurer annotation without merging cases by plate', () => {
    const insurers = [{ id: 'axa', name: 'AXA Sigorta A.Ş.' }, { id: 'allianz', name: 'Allianz Sigorta AŞ' }]
    expect(matchSourceFolderInsurer('34ABC123-AXA SİGORTA', insurers)?.id).toBe('axa')
    expect(matchSourceFolderInsurer('34ABC123 ALLIANZ', insurers)?.id).toBe('allianz')
    expect(matchSourceFolderInsurer('34ABC123 AXA ALLIANZ', insurers)).toBeNull()
    expect(matchSourceFolderInsurer('34ABC123 MAKSAT', insurers)).toBeNull()
    expect(matchSourceFolderInsurer('AXA SİGORTA - 123456 - 34ABC123 GİRİŞ YAPILDI', insurers)?.id).toBe('axa')
    expect(matchSourceFolderInsurer('AXA SİGORTA ALLIANZ - 123456 - 34ABC123', insurers)).toBeNull()
    expect(matchSourceFolderInsurer('34ABC123-AXA', [...insurers, { id: 'another', name: 'AXA Sigorta' }])).toBeNull()
    const overlapping = [{ id: 'base', name: 'HDI Sigorta A.Ş.' }, { id: 'other', name: 'HDI Katılım Sigorta A.Ş.' }]
    expect(matchSourceFolderInsurer('34ABC123-HDI KATILIM', overlapping)?.id).toBe('other')
    expect(matchSourceFolderInsurer('34ABC123-HDI', overlapping)?.id).toBe('base')
    expect(matchSourceFolderInsurer('ANADOLU SİGORTA - 123456 - 34ABC123', [
      { id: 'anadolu', name: 'Anadolu Anonim Türk Sigorta Şirketi' },
    ])?.id).toBe('anadolu')
  })
  it.each([
    'ANADOLU SİGORTA - 123456-1 - 34 ABC 123 GİRİŞ YAPILDI',
    'UNICO SİGORTA--123456-- 34ABC123',
    'ŞEKER SİGORTA 123456-- 34 ABC 123',
    'ZURİCH SİGIORTA--123456-- 34 ABC 123',
  ])('recognizes an insurer-prefixed folder with one unambiguous plate: %s', name => {
    expect(parseSourcePlateFolderName(name)?.plate).toBe('34 ABC 123')
  })
  it.each([
    'ANADOLU SİGORTA - 34ABC123 - 06DEF456',
    'ANADOLU SİGORTA - 123456 - 34ABC12345',
    'ARŞİV - 34ABC123',
    'ANADOLU SİGORTA - 34ABC123XYZ',
  ])('rejects ambiguous insurer labels and unrelated prefixes: %s', name => {
    expect(parseSourcePlateFolderName(name)).toBeNull()
  })
  it.each(['DEĞER KAYBI', 'EKİM 2026', '--- KAPANANLAR', '34ABC123XYZ', '34ABC123 06DEF456', '34ABC123 - 06DEF456', '34ABC12345'])('rejects ambiguous or non-plate %s', name => {
    expect(parseSourcePlateFolderName(name)).toBeNull()
  })
})
