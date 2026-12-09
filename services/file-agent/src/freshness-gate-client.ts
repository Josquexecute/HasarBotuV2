import { spawn } from 'node:child_process'
import path from 'node:path'
import type { FreshnessGateConfig, ValueLossStorageBinding } from './config.js'

/**
 * Session-0-safe per-case freshness gate client (HB-2026-171, HB-2026-167
 * Karar 1'in File Agent entegrasyonu).
 *
 * `deploy/windows-service/pcloud-session0-freshness-gate.mjs`yi ayrı bir
 * alt-süreç olarak çağırır -- doğrudan `import` DEĞİL. Bu bilinçli bir
 * tercih: o araç npm workspace'in (`rootDir: src`) dışındadır, kendi
 * `.d.ts` tipleri yoktur ve zaten yalnız `node:*` builtin'leri kullanan,
 * spawn-dostu, bağımsız bir CLI olarak tasarlanmıştır (kendi CLI
 * sözleşmesi zaten `run-pcloud-session0-freshness-gate.ps1` ile birebir
 * aynı olacak şekilde belgelenmiştir).
 *
 * Her hata yolu (spawn başarısızlığı, geçersiz JSON, beklenmeyen çıkış
 * kodu, zaman aşımı) fail-closed'dır -- asla sessizce "ready" varsayılmaz.
 */

export type FreshnessCheckResult =
  | { readonly ready: true; readonly caseStatus: 'ready'; readonly sourceFolderId?: string; readonly archiveSha256?: string }
  | { readonly ready: false; readonly caseStatus: string; readonly reason: string; readonly sourceFolderId?: string; readonly readBlocked?: true }

const DEFAULT_TIMEOUT_MS = 30_000

export async function checkCaseFreshness(
  freshnessGate: FreshnessGateConfig | undefined,
  rootAbsolute: string,
  relativePath: string,
  options: { readonly timeoutMs?: number; readonly operation?: 'workspace' | 'file_destination'; readonly workspaceId?: string | undefined
    readonly expectedSourceFolderId?: string; readonly valueLossBinding?: ValueLossStorageBinding; readonly requireValueLossSync?: boolean
    readonly archiveFile?: string } = {},
): Promise<FreshnessCheckResult> {
  if (freshnessGate === undefined) {
    return { ready: false, caseStatus: 'unknown', reason: 'freshness_gate_not_configured' }
  }

  const targetCaseRoot = path.join(rootAbsolute, relativePath)
  const binding = options.valueLossBinding
  const providerPath = binding ? [binding.providerPath, relativePath].filter(Boolean).join('/') : relativePath
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  let stdout = ''
  let stderr = ''
  let exitCode: number | null = null
  let timedOut = false

  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, [
        freshnessGate.toolPath,
        '--target-root', targetCaseRoot,
        '--top-level-folder-name', binding?.providerTopLevel ?? freshnessGate.topLevelFolderName,
        '--case-relative-path', providerPath,
        '--pcloud-db', freshnessGate.pcloudLocalDatabasePath,
        '--attestation-store', freshnessGate.attestationStoreDirectory,
        ...(options.operation ? ['--operation', options.operation] : []),
        ...(options.workspaceId ? ['--workspace-id', options.workspaceId] : []),
        ...(options.expectedSourceFolderId ? ['--expected-source-folder-id', options.expectedSourceFolderId] : []),
        ...(binding ? ['--value-loss-path', binding.providerPath,
          '--value-loss-folder-id', binding.providerFolderId, '--value-loss-account-id', binding.providerAccountId] : []),
        ...(binding && options.requireValueLossSync ? ['--value-loss-sync-root', rootAbsolute] : []),
        ...(options.archiveFile ? ['--value-loss-archive-file', options.archiveFile] : []),
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })

      const timer = setTimeout(() => {
        timedOut = true
        child.kill()
      }, timeoutMs)

      child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
      child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
      child.once('error', (error) => { clearTimeout(timer); reject(error) })
      child.once('close', (code) => { clearTimeout(timer); exitCode = code; resolve() })
    })
  } catch (error) {
    return {
      ready: false,
      caseStatus: 'unknown',
      reason: `freshness_gate_spawn_failed: ${(error as Error).message}`,
    }
  }

  if (timedOut) {
    return { ready: false, caseStatus: 'unknown', reason: 'freshness_gate_timeout' }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return {
      ready: false,
      caseStatus: 'unknown',
      reason: `freshness_gate_output_invalid: exit=${String(exitCode)} stderr=${stderr.slice(0, 200)}`,
    }
  }

  if (parsed && typeof parsed === 'object' && 'ErrorCode' in parsed && parsed.ErrorCode === 'PCLOUD_FOLDER_IDENTITY_MISMATCH') {
    return { ready: false, caseStatus: 'conflict', reason: 'pcloud_folder_identity_mismatch' }
  }

  if (
    parsed === null
    || typeof parsed !== 'object'
    || !('CaseStatus' in parsed)
    || typeof (parsed as { CaseStatus: unknown }).CaseStatus !== 'string'
  ) {
    return { ready: false, caseStatus: 'unknown', reason: 'freshness_gate_output_missing_case_status' }
  }

  const caseStatus = (parsed as { CaseStatus: string }).CaseStatus
  const folderId = (parsed as { CaseFolderId?: unknown }).CaseFolderId
  const sourceFolderId = typeof folderId === 'string' && /^[0-9]+$/u.test(folderId) ? folderId : undefined
  if (caseStatus === 'ready' && exitCode === 0) {
    const sha256 = (parsed as { ArchiveSha256?: unknown }).ArchiveSha256
    return { ready: true, caseStatus: 'ready',
      ...(sourceFolderId ? { sourceFolderId } : {}),
      ...(typeof sha256 === 'string' && /^[a-f0-9]{64}$/u.test(sha256) ? { archiveSha256: sha256 } : {}),
    }
  }
  const entries = (parsed as { Entries?: unknown }).Entries
  const readBlocked = caseStatus === 'unknown' && Array.isArray(entries)
    && entries.some(entry => entry?.Reason === 'LOCAL_FILE_READ_BLOCKED')
  return { ready: false, caseStatus, reason: `case_status_${caseStatus}`,
    ...(sourceFolderId ? { sourceFolderId } : {}), ...(readBlocked ? { readBlocked: true } : {}),
  }
}
