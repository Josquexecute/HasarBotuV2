import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type pg from 'pg'
import { z } from 'zod'
import { idSchema, type FolderAlertsResponse } from '@hasarbotu/contracts'
import { folderManagementJoin, pendingPlateCorrection, plateCorrectionIssue } from './folder-management-store.js'

type Item = FolderAlertsResponse['items'][number]
type Reason = Item['reasons'][number]
const code = z.string().regex(/^[a-z0-9_]{1,100}$/i)
const snapshot = z.object({
  organizationId: idSchema, storageRootKey: z.string(), checkedAt: z.string().datetime(),
  items: z.array(z.object({
    caseId: idSchema.optional(), sourceFolderId: z.string().optional(), plate: z.string().max(120).optional(),
    codes: z.array(code).min(1),
  }).refine(item => !!item.caseId || !!(item.sourceFolderId && item.plate))),
})
const scanReport = z.object({
  status: z.enum(['PASS', 'ATTENTION', 'BLOCKED']), checkedAt: z.string().datetime(),
  folderAlerts: snapshot.optional(), partialAlerts: snapshot.optional(),
  visibilityIntegrity: z.object({ status: z.string() }).optional(),
})
const sourceReport = z.object({
  status: z.enum(['PASS', 'PARTIAL', 'RUNNING', 'FAIL']), checkedAt: z.string().datetime(),
  held: z.array(z.object({ caseRelativePath: z.string(), code: code.optional(),
    counts: z.record(code, z.number().int().positive()).optional() })).optional(),
  heldAsOf: z.string().datetime().optional(),
  heldCases: z.number().int().nonnegative().optional(),
})
const profile = z.object({
  policy: z.object({ organizationId: idSchema, storageRootKey: z.string().min(1) }),
  statusFile: z.string(), intervalMs: z.number().min(15_000).max(900_000), localIdentityFile: z.string().optional(),
})

async function readReport(file: string) {
  try { return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')) as unknown }
  catch { return null }
}

// The service chooses these files. No client path or organization override is accepted.
export async function readFolderAlerts(pool: pg.Pool, organizationId: string) {
  const file = process.env.HASARBOTU_FOLDER_DISCOVERY_CONFIG
  const parsed = file && isAbsolute(file) ? profile.safeParse(await readReport(file)) : null
  if (!parsed?.success || parsed.data.policy.organizationId !== organizationId
    || !isAbsolute(parsed.data.statusFile) || resolve(dirname(parsed.data.statusFile)) !== resolve(dirname(file!))) {
    return listFolderAlerts(pool, organizationId)
  }
  const config = parsed.data
  const [scan, refresh] = await Promise.all([readReport(config.statusFile),
    config.localIdentityFile || !process.env.ProgramData ? null
      : readReport(join(process.env.ProgramData, 'HasarBotu', 'office-management', 'source-refresh', 'latest.json'))])
  return listFolderAlerts(pool, organizationId, { config, scan, refresh })
}

function explain(code: string): Reason {
  const reason = (title: string, step: string, level: Reason['level'] = 'warning') => ({ code, title, step, level })
  const compare = 'Ofis Kontrol’de İçerikleri karşılaştır ile iki kopyayı kontrol edin. Eksik dosyaları tamamlayıp yeniden tarayın.'
  switch (code) {
    case 'source_evidence_missing':
      return reason('Taşıma durdu, kaynak kanıtı eksik', 'Ofis Kontrol’de İçerikleri karşılaştır seçeneğini açın. Kopyalar eşleşirse İşlemi doğrula ve kilidi kaldır ile devam edin.', 'blocked')
    case 'manual_recovery_required':
      return reason('Elle kurtarma gerekiyor', 'Taşıma yarıda kalmış olabilir. İki kopyayı ve yedeği karşılaştırmadan işlemi tekrarlamayın.', 'blocked')
    case 'failed_move':
      return reason('Eski taşıma kilidi var', 'Ofis Kontrol’de kaydı inceleyin. Konum ve belgeler doğrulanırsa kilidi kaldırın.', 'blocked')
    case 'case_not_fresh':
      return reason('İçerik doğrulanamadı, taşıma durdu', 'Ofis Kontrol’de İçerikleri karşılaştır ile eksik kanıtları tamamlayın. Doğrulamadan sonra işlemi yeniden planlayın.', 'blocked')
    case 'case_content_conflict':
      return reason('Belge sürümleri çakışıyor', 'Ofis Kontrol’de İçerikleri karşılaştır seçeneğini açın. Uygunsa İki sürümü de koru ile devam edin.', 'blocked')
    case 'empty_target':
      return reason('Sunucu kopyası boş', 'Ofis Kontrol’de İçerikleri karşılaştır seçeneğini açın. Kaynak sürümü doğrulanırsa boş sunucu kopyasını tamamlayın.', 'blocked')
    case 'missing_target':
      return reason('Sunucuda belge eksik', 'Ofis Kontrol’de İçerikleri karşılaştır ile pCloud’daki belgeyi ve kopyalama yönünü kontrol edin.')
    case 'filename_case':
      return reason('Dosya adında harf farkı var', 'Ofis Kontrol’de İçerikleri karşılaştır ile adları inceleyin. Aynı içerikteki ad farkı sunucuda düzeltilebilir.')
    case 'operation_failed':
      return reason('Klasör işlemi başarısız', 'Dosyanın işlem durumunu ve kaynak ile hedef klasörleri inceleyin.', 'blocked')
    case 'PCLOUD_FILE_ROW_NOT_FOUND': case 'PCLOUD_DB_ROW_NOT_FOUND':
      return reason('pCloud’da dosya kaydı bulunamadı', 'Ofis Kontrol’de İçerikleri karşılaştır ile hangi belgenin eksik olduğunu görün. Eşitlemeyi kontrol edin ve kaynak kontrolünü yenileyin.')
    case 'source_held':
      return reason('Kaynak doğrulanamadı', compare)
    case 'folder_identity_mismatch': case 'folder_identity_owner_conflict': case 'folder_identity_unproven':
    case 'relocation_identity_unresolved': case 'folder_relocation_registered_identity_required': case 'folder_relocation_workspace_identity_required':
      return reason('Klasör kimliği doğrulanamadı', 'Kayıtlı konumu kontrol edin. Ofis Kontrol’de İçerikleri karşılaştır ile belge farklarını inceleyip yeniden tarayın.')
    case 'folder_relocation_content_identity_required': case 'folder_relocation_content_changed': case 'source_changed':
      return reason('Klasör veya belgeler değişti', compare)
    case 'folder_workspace_identity_ambiguous': case 'source_previous_path_exists': case 'folder_relocation_location_in_use':
    case 'folder_relocation_rename_conflict': case 'folder_workspace_reserved': case 'folder_location_occupied':
      return reason('Birden fazla klasör veya sahip bulundu', 'Ofis Kontrol’de Diskte plaka ara ile konumları karşılaştırın. Doğru dosya numarasını doğrulayın.')
    case 'folder_relocation_plate_target_missing': case 'folder_relocation_plate_mismatch': case 'folder_relocation_plate_in_use':
    case 'folder_nonstandard_plate_requires_review': case 'folder_relocation_plate_correction_stale':
      return reason('Plaka ile klasör eşleşmiyor', 'Kayıtlı plaka ve klasör adını kontrol edin. Gerekirse plaka düzeltme talebini değiştirin.')
    case 'folder_relocation_backup_failed':
      return reason('Klasör yedeği doğrulanamadı', 'Sunucudaki boş alanı ve yedek dizinini kontrol edip yeniden tarayın.')
    case 'folder_relocation_rename_failed':
      return reason('Klasör adı değiştirilemedi', 'Açık belgeleri kapatın, yazma iznini kontrol edip yeniden tarayın.')
    case 'folder_relocation_cloud_identity_missing':
      return reason('Klasör kimliği bekleniyor', 'Eşitleme tamamlandığında klasör otomatik kontrol edilir. Devam ederse disk konumunu inceleyin.', 'waiting')
    case 'plate_correction_pending':
      return reason('Plaka düzeltmesi bekliyor', 'Klasör bağlantısında beklenen plakayı ve varsa düzeltme talebini kontrol edin.', 'waiting')
    case 'folder_relocation_operation_active':
      return reason('Dosyada işlem sürüyor', 'İşlem tamamlandıktan sonra listeyi yenileyin.', 'waiting')
    case 'folder_not_assigned':
      return reason('Klasör ataması tamamlanmadı', 'Dosya kartında klasör oluşturma işlemini kontrol edin. Ofis Kontrol’den diskte arayın.')
    case 'location_unverified':
      return reason('Konum doğrulanamadı', 'Kaynak ve sunucu klasörlerini kontrol edin. Ofis Kontrol’de Yeniden doğrula seçeneğini kullanın.')
    default:
      return reason('Klasör kontrolü tamamlanamadı', 'Ofis Kontrol’de kaydı ve disk konumunu inceleyip yeniden tarayın.')
  }
}

type Reports = { config: z.infer<typeof profile>; scan: unknown; refresh: unknown }

export async function listFolderAlerts(pool: pg.Pool, organizationId: string, reports?: Reports): Promise<FolderAlertsResponse> {
  const notices: string[] = []
  const config = reports?.config.policy.organizationId === organizationId ? reports.config : undefined
  const scan = config && scanReport.safeParse(reports?.scan).data
  const source = config && !config.localIdentityFile ? sourceReport.safeParse(reports?.refresh).data : undefined
  const current = (s?: z.infer<typeof snapshot>) => s?.organizationId === organizationId && s.storageRootKey === config?.policy.storageRootKey ? s : undefined
  const full = current(scan?.folderAlerts), partial = current(scan?.partialAlerts)
  const old = (at: string, max: number) => Date.now() - Date.parse(at) > max || Date.parse(at) > Date.now() + 60_000
  if (!scan) notices.push('Tarama raporu okunamadı. Ofis Kontrol’de Klasör tarama servisini ve bağlantıyı kontrol edin.')
  else {
    if (scan.status === 'BLOCKED') notices.push('Son tarama başarısız. Kaynağı ve tarama servisini kontrol edin. Önceki sonuçlar korunuyor.')
    else if (partial) notices.push('Klasörler yeniden kontrol ediliyor. Son tam taramadaki uyarılar da gösteriliyor.')
    if (!full || old(full.checkedAt, Math.max(300_000, 3 * config!.intervalMs))) notices.push('Güncel tam tarama yok. Liste eksik olabilir.')
    if (scan.status !== 'BLOCKED' && scan.visibilityIntegrity?.status !== 'PASS') notices.push('Dosya listesinin eksiksiz olduğu doğrulanamadı.')
  }
  if (config && !config.localIdentityFile) {
    if (!source || source.status === 'FAIL') notices.push('Kaynak kontrolü tamamlanamadı. pCloud bağlantısını kontrol edin.')
    else if (source.status === 'RUNNING') notices.push('Kaynak kontrolü sürüyor. Tamamlandığında listeyi yenileyin.')
    else if (old(source.checkedAt, 36 * 3600_000)) notices.push('Kaynak kontrolü güncel değil. Ofis Kontrol’de kaynak kontrolünü yenileyin.')
  }
  const scanned = [...(full?.items ?? []), ...(partial?.items ?? [])]
  const held = new Map((source?.held ?? []).map(h => [h.caseRelativePath.replaceAll('\\', '/'), h]))
  if (source?.status === 'PARTIAL' && (!held.size || (source.heldCases ?? 0) > held.size)) notices.push('Bazı kaynak uyarıları dosyaya bağlanamadı.')
  const records = (await pool.query<{
    id: string; office: string; plate: string; archived: boolean; path: string | null; verification: string | null
    failure: string | null; correction: string | null; lifecycle: 'open' | 'closed'
  }>(`WITH latest AS (
    SELECT DISTINCT ON (case_id) case_id,status,failure_reason_code,expected_case_version,source_relative_path
    FROM case_lifecycle_operations WHERE organization_id=$1 ORDER BY case_id,created_at DESC,id DESC
  ), checks AS (
    SELECT c.id,c.office_number AS office,c.plate,c.is_archived AS archived,c.lifecycle_status AS lifecycle,l.relative_path AS path,l.verification_status AS verification,
      CASE WHEN o.status='manual_recovery_required' OR f.manual THEN
        CASE WHEN o.failure_reason_code='source_evidence_missing' THEN 'source_evidence_missing' ELSE 'manual_recovery_required' END
        WHEN f.blocked AND o.status='failed' AND o.expected_case_version=c.version AND o.source_relative_path=l.relative_path THEN
          CASE WHEN o.failure_reason_code IN ('case_not_fresh','case_content_conflict') THEN o.failure_reason_code ELSE 'operation_failed' END
        WHEN f.blocked THEN 'failed_move'
      END AS failure,
      CASE WHEN ${pendingPlateCorrection} THEN coalesce(${plateCorrectionIssue},'plate_correction_pending') END AS correction
    FROM cases c LEFT JOIN case_locations l ON l.organization_id=c.organization_id AND l.case_id=c.id
    LEFT JOIN latest o ON o.case_id=c.id
    LEFT JOIN LATERAL (
      SELECT bool_or(fo.status='manual_recovery_required') AS manual,
        bool_or(fo.status='failed') AS blocked
      FROM case_file_operations fo WHERE fo.organization_id=c.organization_id AND fo.case_id=c.id
        AND fo.status IN ('failed','manual_recovery_required')
    ) f ON true
    ${folderManagementJoin}
    WHERE c.organization_id=$1 AND coalesce(m.details->>'disposition','')<>'removed'
      AND ($2::text IS NULL OR l.storage_root_key=$2 OR l.id IS NULL)
  ) SELECT * FROM checks WHERE id=ANY($3::uuid[]) OR correction IS NOT NULL
    OR (NOT archived AND (failure IS NOT NULL OR verification IS DISTINCT FROM 'verified' OR path=ANY($4::text[])))`,
  [organizationId, config?.policy.storageRootKey ?? null, scanned.flatMap(s => s.caseId ?? []), [...held.keys()]])).rows
  const entries = new Map<string, Item>()
  const rank = { blocked: 0, warning: 1, waiting: 2 }
  function add(item: Item, code: string, count?: number) {
    const reason = explain(code)
    if (count) reason.step = count + ' belge. ' + reason.step
    if (!item.reasons.some(r => r.title === reason.title)) item.reasons.push(reason)
  }
  for (const row of records) {
    const item: Item = { caseId: row.id, plate: row.plate, office: row.office, archived: row.archived, lifecycleStatus: row.lifecycle, reasons: [] }
    entries.set(row.id, item)
    if (row.failure) add(item, row.failure)
    if (row.correction) add(item, row.correction)
    if (!row.archived && row.verification !== 'verified') add(item, 'location_unverified')
    if (row.path && held.has(row.path)) {
      const entry = held.get(row.path)!
      if (entry.counts && Object.keys(entry.counts).length) {
        for (const [code, count] of Object.entries(entry.counts)) add(item, code, count)
      } else add(item, entry.code ?? 'source_held')
      held.delete(row.path)
    }
  }
  if (held.size) notices.push(held.size + ' kaynak kaydı güncel konumla eşleşmedi. Kaynak kontrolünü yenileyin.')
  for (const s of scanned) {
    const key = s.caseId ?? 'folder-' + s.sourceFolderId
    if (s.caseId && !entries.has(key)) continue
    if (!entries.has(key)) entries.set(key, { caseId: null, office: null, plate: s.plate!, archived: false, reasons: [] })
    const item = entries.get(key)!
    for (const c of s.codes) if (c !== 'plate_correction_pending' || !item.reasons.length) add(item, c)
  }
  const items = [...entries.values()].filter(item => item.reasons.length)
  for (const item of items) item.reasons.sort((a, b) => rank[a.level] - rank[b.level])
  items.sort((a, b) => rank[a.reasons[0]!.level] - rank[b.reasons[0]!.level]
    || (a.office ?? a.plate).localeCompare(b.office ?? b.plate, 'tr', { numeric: true }))
  return { scannedAt: full?.checkedAt ?? null, sourceCheckedAt: source?.heldAsOf ?? source?.checkedAt ?? null, notices, items }
}
