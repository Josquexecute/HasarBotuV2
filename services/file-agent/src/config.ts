/**
 * File Agent yerel yapılandırması (Paket 14).
 *
 * MUTLAK root yolları YALNIZ burada (cihazın yerel config'inde) bulunur ve
 * API/DB/audit/log'a ASLA gönderilmez. Agent kimliği (id + secret) makine
 * kimlik bilgisidir; kullanıcı oturumundan ayrıdır. Gerçek config commit
 * EDİLMEZ; ortam değişkenlerinden veya güvenli yerel dosyadan yüklenir.
 */
/**
 * Session-0-safe per-case freshness gate yapılandırması (HB-2026-171,
 * HB-2026-167 Karar 1'in File Agent entegrasyonu). Tanımlıysa, kritik
 * (yazan) işlemlerden HEMEN ÖNCE `pcloud-session0-freshness-gate.mjs`
 * ayrı bir alt-süreç olarak çağrılır (P:\'ye hiçbir bağımlılığı yoktur,
 * yalnız node:* builtin'leri kullanır -- npm workspace/rootDir sınırları
 * dışında, bilerek spawn-friendly). Tanımlı DEĞİLSE, kritik işlemler
 * fail-closed reddedilir (`case_not_fresh`/`freshness_gate_not_configured`)
 * -- sessizce atlanmaz.
 */
export interface FreshnessGateConfig {
  /** deploy/windows-service/pcloud-session0-freshness-gate.mjs yolu. */
  readonly toolPath: string
  /** pCloud yerel SQLite DB'sinin MUTLAK yolu (data.db). */
  readonly pcloudLocalDatabasePath: string
  /** pCloud DB'nin klasör ağacındaki üst-düzey (şirket) klasör adı. */
  readonly topLevelFolderName: string
  /** Attestation kayıtlarının MUTLAK dizini. */
  readonly attestationStoreDirectory: string
}

export interface ValueLossStorageBinding {
  readonly physicalRoot: string
  readonly providerTopLevel: string
  readonly providerPath: string
  readonly providerFolderId: string
  readonly providerAccountId: string
}

export interface AgentConfig {
  readonly fieldPhotosEnabled?: boolean
  readonly trackingEnabled?: boolean
  readonly apiBaseUrl: string
  readonly agentId: string
  readonly agentSecret: string
  /** storageRootKey -> cihazdaki MUTLAK root yolu (yalnız yerel). */
  readonly roots: Readonly<Record<string, string>>
  readonly valueLossArchiveRootKeys?: readonly string[]
  readonly valueLossArchiveBindings?: Readonly<Record<string, ValueLossStorageBinding>>
  readonly valueLossOutputBinding?: ValueLossStorageBinding
  readonly leaseSeconds: number
  /** Boş kuyrukta bir sonraki claim'e kadar bekleme (ms). */
  readonly pollIntervalMs: number
  /** Tanımsızsa kritik işlemler fail-closed reddedilir, sessizce atlanmaz. */
  readonly freshnessGate: FreshnessGateConfig | undefined
}

export class AgentConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AgentConfigError'
  }
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key]
  if (value === undefined || value.trim().length === 0) {
    throw new AgentConfigError(`missing required env: ${key}`)
  }
  return value.trim()
}

/**
 * Ortamdan yükler. `HASARBOTU_AGENT_ROOTS` JSON'dur:
 * `{"office-primary": "P:\\OFIS"}`. Değerler yerel
 * mutlak yollardır ve dışarı sızdırılmaz.
 */
export function loadAgentConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AgentConfig {
  const rootsRaw = required(env, 'HASARBOTU_AGENT_ROOTS')
  let roots: Record<string, string>
  try {
    const parsed: unknown = JSON.parse(rootsRaw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('roots must be an object')
    }
    roots = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== 'string' || value.length === 0) throw new Error(`invalid root path for ${key}`)
      roots[key] = value
    }
  } catch {
    // JSON.parse diagnostics can quote environment values, including local paths.
    throw new AgentConfigError('invalid HASARBOTU_AGENT_ROOTS: expected a JSON object with non-empty string paths')
  }

  const leaseSeconds = Number(env.HASARBOTU_AGENT_LEASE_SECONDS ?? '120')
  const pollIntervalMs = Number(env.HASARBOTU_AGENT_POLL_MS ?? '5000')
  if (env.HASARBOTU_TRACKING_ENABLED !== undefined && !['true','false'].includes(env.HASARBOTU_TRACKING_ENABLED)) throw new AgentConfigError('invalid HASARBOTU_TRACKING_ENABLED: expected true or false')
  if (env.HASARBOTU_FIELD_PHOTOS_ENABLED !== undefined && !['true','false'].includes(env.HASARBOTU_FIELD_PHOTOS_ENABLED)) throw new AgentConfigError('invalid HASARBOTU_FIELD_PHOTOS_ENABLED: expected true or false')
  return {
    trackingEnabled: env.HASARBOTU_TRACKING_ENABLED !== 'false',
    fieldPhotosEnabled: env.HASARBOTU_FIELD_PHOTOS_ENABLED === 'true',
    apiBaseUrl: required(env, 'HASARBOTU_API_BASE_URL'),
    agentId: required(env, 'HASARBOTU_AGENT_ID'),
    agentSecret: required(env, 'HASARBOTU_AGENT_SECRET'),
    roots,
    ...loadValueLossStorage(env),
    leaseSeconds: Number.isFinite(leaseSeconds) && leaseSeconds > 0 ? leaseSeconds : 120,
    pollIntervalMs: Number.isFinite(pollIntervalMs) && pollIntervalMs > 0 ? pollIntervalMs : 5000,
    freshnessGate: loadFreshnessGateConfigFromEnv(env),
  }
}

function loadValueLossStorage(env: NodeJS.ProcessEnv) {
  const valueLossArchiveRootKeys = (env.HASARBOTU_VALUE_LOSS_ARCHIVE_ROOT_KEYS ?? '').split(',').map(key => key.trim()).filter(Boolean)
  const readBinding = (input: unknown): ValueLossStorageBinding => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error()
    const { physicalRoot, providerTopLevel, providerPath, providerFolderId, providerAccountId } = input as Record<string, unknown>
    if (typeof physicalRoot !== 'string' || !physicalRoot.trim()
      || typeof providerTopLevel !== 'string' || !providerTopLevel.trim()
      || typeof providerPath !== 'string' || !providerPath.trim()
      || typeof providerFolderId !== 'string' || !/^[1-9][0-9]*$/u.test(providerFolderId)
      || typeof providerAccountId !== 'string' || !/^[1-9][0-9]*$/u.test(providerAccountId)) throw new Error()
    return { physicalRoot, providerTopLevel, providerPath, providerFolderId, providerAccountId }
  }
  try {
    const archives: unknown = JSON.parse(env.HASARBOTU_VALUE_LOSS_ARCHIVE_BINDINGS ?? '{}')
    if (!archives || typeof archives !== 'object' || Array.isArray(archives)) throw new Error()
    return {
      valueLossArchiveRootKeys,
      valueLossArchiveBindings: Object.fromEntries(Object.entries(archives).map(([key, value]) => [key, readBinding(value)])),
      ...(env.HASARBOTU_VALUE_LOSS_OUTPUT_BINDING === undefined ? {}
        : { valueLossOutputBinding: readBinding(JSON.parse(env.HASARBOTU_VALUE_LOSS_OUTPUT_BINDING)) }),
    }
  } catch {
    throw new AgentConfigError('invalid HASARBOTU_VALUE_LOSS_ARCHIVE_BINDINGS or HASARBOTU_VALUE_LOSS_OUTPUT_BINDING')
  }
}

/**
 * Dört değişkenin TÜMÜ verilmişse etkin bir yapılandırma döner. HİÇBİRİ
 * verilmemişse `undefined` döner (özellik henüz yapılandırılmamış --
 * kritik işlemler yine de fail-closed reddedilir, ama bu net bir
 * "yapılandırılmadı" durumu olarak, KISMEN yapılandırılmış (bazıları
 * verilmiş bazıları eksik) bir durumdan ayrı raporlanır). Kısmi
 * yapılandırma başlangıçta AgentConfigError fırlatır -- bir kritik işlem
 * ilk denendiğinde değil, servis başlarken hemen yakalanır.
 */
function loadFreshnessGateConfigFromEnv(env: NodeJS.ProcessEnv): FreshnessGateConfig | undefined {
  const keys = [
    'HASARBOTU_AGENT_FRESHNESS_GATE_TOOL_PATH',
    'HASARBOTU_AGENT_PCLOUD_DB_PATH',
    'HASARBOTU_AGENT_PCLOUD_TOP_LEVEL_FOLDER',
    'HASARBOTU_AGENT_ATTESTATION_STORE',
  ] as const
  const present = keys.filter((key) => env[key] !== undefined && env[key]!.trim().length > 0)
  if (present.length === 0) return undefined
  if (present.length !== keys.length) {
    const missing = keys.filter((key) => !present.includes(key))
    throw new AgentConfigError(`partial freshness gate config -- missing: ${missing.join(', ')}`)
  }
  return {
    toolPath: required(env, 'HASARBOTU_AGENT_FRESHNESS_GATE_TOOL_PATH'),
    pcloudLocalDatabasePath: required(env, 'HASARBOTU_AGENT_PCLOUD_DB_PATH'),
    topLevelFolderName: required(env, 'HASARBOTU_AGENT_PCLOUD_TOP_LEVEL_FOLDER'),
    attestationStoreDirectory: required(env, 'HASARBOTU_AGENT_ATTESTATION_STORE'),
  }
}
