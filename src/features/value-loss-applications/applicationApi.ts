import { valueLossApplicationsRoute as api } from '@hasarbotu/contracts'

const messages: Record<number, string> = {
  401: 'Oturumunuz sona erdi.', 403: 'Bu işlem için yetkiniz bulunmuyor.',
  404: 'Kayıt veya kaynak bulunamadı.', 429: 'Önizleme şu anda meşgul. Biraz sonra yeniden deneyin.', 409: 'İstek veya kaynak değişti. Önizlemeyi yenileyin.',
}
const conflicts: Record<string, string> = {
  research_evidence_incomplete: 'Nihai kabul için son dosyalanan tam araştırma paketi gerekir.',
  research_binding_required: 'Nihai kabul için tam pakete bağlı gerçek hasar aidiyeti kaydı gerekir.',
  research_binding_source_unverified: 'Onarım tutarı dayanağının sayfasını ve güncel belgesini yeniden doğrulayın.',
  research_cost_source_required: 'Onarım tutarı için başvuruya bağlı güncel bir PDF seçin.',
  research_package_changed: 'Dosyalanan ZIP kayıp veya SHA-256 özeti değişmiş.',
  research_independent_approval_required: 'Paketi dosyalayandan ayrı, yetkili bir eksper kabul vermelidir.',
  research_acceptance_changed: 'Paket veya kabul kaydı değişti. Dosyalama adımını yeniden açın.',
}

export async function request<T>(path: string, schema: { parse: (value: unknown) => T }, signal?: AbortSignal, body?: object): Promise<T> {
  const result = await fetch(api + path, {
    credentials: 'same-origin', cache: 'no-store', ...(signal ? { signal } : {}),
    ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  })
  if (!result.ok) {
    if (result.status === 404 && path.startsWith('?')) throw new Error('Değer Kaybı modülü bu ofis sunucusunda henüz etkin değil.')
    const body = result.status === 409 ? await result.json().catch(() => null) : null
    throw new Error((typeof body?.code === 'string' && Object.hasOwn(conflicts, body.code) ? conflicts[body.code] : undefined)
      ?? messages[result.status] ?? 'İşlem tamamlanamadı. Yeniden deneyin.')
  }
  return schema.parse(await result.json())
}

export const errorText = (error: unknown) => error instanceof Error && error.name === 'Error' ? error.message : 'İşlem tamamlanamadı. Yeniden deneyin.'
