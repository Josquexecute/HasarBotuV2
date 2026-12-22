import type { JobResultRequestInput, JobResultResponse } from '@hasarbotu/contracts'
import type { AgentApiClient } from './api-client.js'
import { AgentApiError } from './api-client.js'
import { maintainJobLease } from './job-lease.js'
import type { AgentConfig } from './config.js'
import { verifyTarget } from './verifier.js'
import { provisionCaseWorkspace } from './workspace-provisioner.js'
import { executeFileOperation } from './file-operation-executor.js'
import { extractPdfText, type PdfTextExtractionResult } from './pdf-text-extractor.js'
import { extractPolicyOcr, type PolicyOcrExtractionResult } from './policy-ocr-extractor.js'
import { probeRootHealth } from './root-health.js'
import { checkCaseFreshness } from './freshness-gate-client.js'
import { startDocumentTracker } from './document-tracker.js'
import { lstat } from 'node:fs/promises'
import { resolveUnderRoot } from './path-resolver.js'
import { runFieldPhotoOnce } from './field-photo-worker.js'
import { matchesCaseFolder } from './folder-identity.js'
import { releaseWindowsDocumentLocks } from './windows-lock-diagnostics.js'

/**
 * File Agent çalışma döngüsü (Paket 14). Bir işi claim eder, yerel root
 * eşlemesiyle güvenle çözer, GERÇEK dosyadan doğrular ve sonucu API'ye bildirir.
 * Uzun hash sırasında lease heartbeat ile korunur. Agent doğrudan DB'ye yazmaz.
 */
export type RunOnceResult =
  | { readonly kind: 'no_work' }
  | { readonly kind: 'storage_unavailable' }
  | { readonly kind: 'reported'; readonly jobId: string; readonly outcome: string; readonly reported: JobResultResponse }

/**
 * D4 fail-closed: yapılandırılmış köklerden biri tamamen erişilemezse (kök
 * kayıp/sürücü değil/reparse point) yeni iş HİÇ claim EDİLMEZ. Bu, uzun bir
 * `P:\` kesintisinde işlerin tekrar tekrar claim edilip anında başarısız
 * olarak attempt bütçesini tüketmesini (ve zamanla sessizce `dead_letter`a
 * düşmesini) ÖNLER — kesinti boyunca işler `pending` kalır (PENDING_STORAGE).
 * Yalnız HAFİF (yazma probu OLMAYAN) kontrol yapılır; belirli bir fiziksel
 * işin yazma-yeteneği ihtiyacı ilgili yürütücüde AYRICA doğrulanır.
 */
async function allConfiguredRootsReachable(roots: Readonly<Record<string, string>>): Promise<boolean> {
  for (const rootAbsolute of Object.values(roots)) {
    const health = await probeRootHealth(rootAbsolute, undefined, { verifyWritable: false })
    if (!health.ok) return false
  }
  return true
}

export async function runOnce(client: AgentApiClient, config: AgentConfig): Promise<RunOnceResult> {
  if (!(await allConfiguredRootsReachable(config.roots))) {
    return { kind: 'storage_unavailable' }
  }

  const job = await client.claim()
  if (job === null) return { kind: 'no_work' }

  const lease = maintainJobLease(client, job.id, job.leaseExpiresAt)

  let result
  try {
    lease.check()
    const payload = job.payload
    const fileJob = payload.kind === 'file' || payload.kind === 'policy_ocr' || payload.kind === 'pdf_text_extraction'
    const rootForFileJob = fileJob ? config.roots[payload.storageRootKey] : undefined
    if (fileJob && (!rootForFileJob || !payload.caseFolderGuard
      || !await matchesCaseFolder(rootForFileJob, payload.caseFolderGuard.folder, payload.caseFolderGuard.identity, config.freshnessGate))) {
      result = { outcome: 'failed' as const, errorCode: 'folder_identity_unverified' }
    } else if (payload.kind === 'policy_ocr') {
      const rootAbsolute = config.roots[payload.storageRootKey]
      if (rootAbsolute === undefined) result = { outcome: 'failed' as const, errorCode: 'unknown_root_mapping' }
      else {
        result = await extractPolicyOcr(rootAbsolute, payload, {
          onHeartbeat: async (phase) => { await lease.heartbeat(phase) },
          onChunk: async (chunk) => { lease.check(); await client.reportPolicyOcrChunk(job.id, chunk) },
        })
      }
    } else if (payload.kind === 'pdf_text_extraction') {
      const rootAbsolute = config.roots[payload.storageRootKey]
      if (rootAbsolute === undefined) result = { outcome: 'failed' as const, errorCode: 'unknown_root_mapping' }
      else {
        result = await extractPdfText(rootAbsolute, payload, {
          onHeartbeat: async () => { await lease.heartbeat('applying') },
          onChunk: async (chunk) => { lease.check(); await client.reportExtractionChunk(job.id, chunk) },
        })
      }
    } else if (payload.kind === 'file_operation' || payload.kind === 'file_operation_cleanup') {
      const { source, destination, folderIdentity } = payload
      const sourceRootAbsolute = config.roots[source.storageRootKey]
      const destinationRootAbsolute = config.roots[destination.storageRootKey]
      if (sourceRootAbsolute === undefined || destinationRootAbsolute === undefined) {
        result = { outcome: 'failed' as const, errorCode: 'unknown_root_mapping' }
      } else {
        const identity = folderIdentity ?? undefined
        const missing = (root: string, folder: string) => lstat(resolveUnderRoot(root, folder)).then(
          () => false, (error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return true
            if (error.code === 'EACCES' || error.code === 'EPERM') return false
            throw error
          },
        )
        const [sourceMissing, destinationMissing] = await Promise.all([
          missing(sourceRootAbsolute, source.relativePath), missing(destinationRootAbsolute, destination.relativePath),
        ])
        const pcloudId = identity?.kind === 'pcloud' ? identity.sourceFolderId : undefined
        const sourceProof = sourceMissing || pcloudId !== undefined
          || await matchesCaseFolder(sourceRootAbsolute, source.relativePath, identity)
        const destinationProof = destinationMissing || pcloudId !== undefined
          || await matchesCaseFolder(destinationRootAbsolute, destination.relativePath, identity)
        if (sourceMissing && destinationMissing) {
          result = { outcome: 'missing' as const, errorCode: 'source_missing' }
        } else if (!sourceProof || !destinationProof) {
          result = { outcome: 'failed' as const, errorCode: 'folder_identity_unverified' }
        } else {
          // Snapshotting the same locked pCloud database twice in parallel can starve both checks.
          const timeoutMs = 120_000
          const readSourceFreshness = () => checkCaseFreshness(config.freshnessGate, sourceRootAbsolute, source.relativePath,
            pcloudId ? { timeoutMs, expectedSourceFolderId: pcloudId } : { timeoutMs })
          let sourceFreshness = sourceMissing ? undefined : await readSourceFreshness()
          const destinationFreshness = await checkCaseFreshness(config.freshnessGate, destinationRootAbsolute, destination.relativePath,
            pcloudId && !destinationMissing ? { timeoutMs, expectedSourceFolderId: pcloudId } : { timeoutMs, operation: 'file_destination' })
          const mismatched = (freshness: typeof sourceFreshness) => freshness && pcloudId !== undefined &&
            (freshness.ready ? freshness.sourceFolderId !== pcloudId : freshness.reason === 'pcloud_folder_identity_mismatch')
          if (destinationFreshness.ready && (destinationMissing || !mismatched(destinationFreshness)) && payload.releaseBlockingDocuments &&
            sourceFreshness && !sourceFreshness.ready && sourceFreshness.readBlocked &&
            (!pcloudId || sourceFreshness.sourceFolderId === pcloudId)) {
            lease.check()
            if (await releaseWindowsDocumentLocks(sourceRootAbsolute, source.relativePath, lease.signal)) {
              sourceFreshness = await readSourceFreshness()
            }
          }
          if (mismatched(sourceFreshness) || !destinationMissing && mismatched(destinationFreshness)) {
            result = { outcome: 'failed' as const, errorCode: 'folder_identity_unverified' }
          } else if (sourceFreshness?.ready === false || !destinationFreshness.ready) {
            const conflict = payload.kind === 'file_operation' &&
              (sourceFreshness?.caseStatus === 'conflict' || destinationFreshness.caseStatus === 'conflict')
            result = { outcome: 'failed' as const, errorCode: conflict ? 'case_content_conflict' : 'case_not_fresh' }
          } else {
            await lease.heartbeat(payload.kind === 'file_operation' ? 'applying' : 'cleanup')
            result = await executeFileOperation(config.roots, payload, undefined, lease)
          }
        }
      }
    } else {
      const rootAbsolute = config.roots[payload.storageRootKey]
      if (rootAbsolute === undefined) {
        result = { outcome: 'failed' as const, errorCode: 'unknown_root_mapping' }
      } else if (payload.kind === 'workspace') {
        const freshness = await checkCaseFreshness(config.freshnessGate, rootAbsolute, payload.relativePath, { operation: 'workspace', workspaceId: payload.workspaceId })
        if (!freshness.ready) {
          result = { outcome: 'failed' as const, errorCode: 'case_not_fresh' }
        } else {
          await lease.heartbeat('applying')
          result = await provisionCaseWorkspace(rootAbsolute, payload, {
            beforeCreate: () => lease.check(),
            onVerifying: async () => {
              await lease.heartbeat('verifying')
            },
          })
        }
      } else if (payload.kind === 'directory') {
        const identity = payload.folderIdentity
        result = identity && await matchesCaseFolder(rootAbsolute, payload.relativePath, identity, config.freshnessGate)
          ? { outcome: 'verified' as const, observedFolderIdentity: identity }
          : { outcome: 'failed' as const, errorCode: 'folder_identity_unverified' }
      } else {
        result = await verifyTarget(rootAbsolute, payload)
      }
    }

    lease.check()
    const reportInput: JobResultRequestInput = {
      outcome: result.outcome,
      ...('observedHash' in result && result.observedHash !== undefined
        ? { observedHash: result.observedHash }
        : {}),
      ...('observedSize' in result && result.observedSize !== undefined
        ? { observedSize: result.observedSize }
        : {}),
      ...('observedFolderIdentity' in result ? { observedFolderIdentity: result.observedFolderIdentity } : {}),
      ...('errorCode' in result && result.errorCode !== undefined
        ? { errorCode: result.errorCode }
        : {}),
      ...('fileOperation' in result && result.fileOperation !== undefined ? { fileOperation: result.fileOperation } : {}),
      ...('fileLock' in result && result.fileLock !== undefined ? { fileLock: result.fileLock } : {}),
      ...((result as PdfTextExtractionResult).pdfExtraction !== undefined ? { pdfExtraction: (result as PdfTextExtractionResult).pdfExtraction } : {}),
      ...((result as PolicyOcrExtractionResult).policyOcr !== undefined ? { policyOcr: (result as PolicyOcrExtractionResult).policyOcr } : {}),
    }
    const reported = await client.reportResult(job.id, reportInput)
    return { kind: 'reported', jobId: job.id, outcome: result.outcome, reported }
  } finally {
    lease.stop()
  }
}

/** Sürekli döngü: iş varken hemen devam eder, boş kuyrukta/depoda poll aralığı bekler. */
export async function runLoop(
  client: AgentApiClient,
  config: AgentConfig,
  options: {
    readonly signal?: AbortSignal
    /** Ham exception yerine yalnız güvenli döngü hata/durum kodu bildirilir. */
    readonly onCycleError?: (code: 'api_unavailable' | 'agent_cycle_failed' | 'storage_unavailable') => void
  } = {},
): Promise<void> {
  const { signal } = options
  const stopTracker = config.trackingEnabled ? startDocumentTracker(config,signal,() => options.onCycleError?.('agent_cycle_failed')) : undefined
  try {
  while (signal === undefined || !signal.aborted) {
    try {
      if (config.fieldPhotosEnabled) {
        try { await runFieldPhotoOnce(config, signal) }
        catch { if (!signal?.aborted) options.onCycleError?.('agent_cycle_failed') }
      }
      if (signal?.aborted) break
      const result = await runOnce(client, config)
      if (result.kind === 'storage_unavailable') options.onCycleError?.('storage_unavailable')
      if (result.kind !== 'no_work' && result.kind !== 'storage_unavailable') continue
    } catch (error) {
      options.onCycleError?.(error instanceof AgentApiError ? 'api_unavailable' : 'agent_cycle_failed')
    }
    if (signal === undefined || !signal.aborted) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, config.pollIntervalMs))
    }
  }
  } finally { await stopTracker?.() }
}
