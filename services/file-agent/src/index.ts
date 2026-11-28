import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAgentApiClient } from './api-client.js'
import { loadAgentConfigFromEnv } from './config.js'
import { runLoop } from './agent.js'
import { readCaseFileAgentConnection } from '@hasarbotu/contracts'
import { startCaseFileServer } from './case-file-server.js'

export {
  loadAgentConfigFromEnv,
  AgentConfigError,
  type AgentConfig,
  type FreshnessGateConfig,
} from './config.js'
export { checkCaseFreshness, type FreshnessCheckResult } from './freshness-gate-client.js'
export {
  assertRealPathUnderRoot,
  DEFAULT_MAX_ABSOLUTE_PATH_LENGTH,
  isUnderRoot,
  PathSafetyError,
  resolveUnderRoot,
} from './path-resolver.js'
export {
  nodeRootHealthFileSystem,
  probeRootHealth,
  ROOT_HEALTH_PROBE_FILENAME,
  STORAGE_UNAVAILABLE_ERROR_CODE,
  type RootHealthCode,
  type RootHealthFileSystem,
  type RootHealthOptions,
  type RootHealthResult,
  type RootHealthStats,
} from './root-health.js'
export { streamSha256, verifyTarget, type VerifyResult } from './verifier.js'
export { AgentApiError, createAgentApiClient, type AgentApiClient, type AgentApiClientOptions } from './api-client.js'
export { runLoop, runOnce, type RunOnceResult } from './agent.js'
export {
  provisionCaseWorkspace,
  type WorkspaceProvisionHooks,
  type WorkspaceProvisionResult,
} from './workspace-provisioner.js'
export {
  buildWorkspaceManifest,
  executeFileOperation,
  nodeFileSystemAdapter,
  type FileOperationExecutionResult,
  type FileSystemAdapter,
  type WorkspaceManifest,
  type WorkspaceManifestEntry,
} from './file-operation-executor.js'
export { extractPdfText, type PdfTextExtractionResult, type PdfTextExtractorHooks } from './pdf-text-extractor.js'
export { extractPolicyOcr, type PolicyOcrExtractionResult, type PolicyOcrExtractorHooks } from './policy-ocr-extractor.js'
export {
  OOXML_READONLY_EXTRACTOR_VERSION,
  OoxmlExtractorError,
  assertWorkbookHashUnchanged,
  assertWorkbookSha256,
  extractOoxmlWorkbook,
  getOoxmlCell,
  getOoxmlSheet,
  resolveOoxmlRelationshipTarget,
  sha256WorkbookBytes,
  type OoxmlCell,
  type OoxmlDataValidation,
  type OoxmlHiddenColumn,
  type OoxmlWorkbook,
  type OoxmlWorksheet,
} from './ooxml-readonly-extractor.js'

/**
 * Import edildiğinde döngü BAŞLAMAZ. Yalnız gerçek entrypoint doğrudan
 * çalıştırıldığında (node dist/index.js) yerel config'ten yüklenip başlar.
 */
async function main(): Promise<void> {
  const config = loadAgentConfigFromEnv()
  let stopFiles
  try {
    const connection = readCaseFileAgentConnection(process.env)
    if (connection) stopFiles = await startCaseFileServer(config, connection)
  } catch {
    console.error('Central document explorer disabled: check connection, freshness gate, staging directory and loopback port')
  }
  const client = createAgentApiClient({ baseUrl: config.apiBaseUrl, agentId: config.agentId, secret: config.agentSecret })
  const shutdown = new AbortController()
  const stop = () => shutdown.abort()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    await runLoop(client, config, {
      signal: shutdown.signal,
      onCycleError: (code) => console.error(
        code === 'storage_unavailable'
          ? 'File Agent: storage root unreachable, not claiming new jobs (PENDING_STORAGE)'
          : `File Agent cycle failed: ${code}`,
      ),
    })
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    await stopFiles?.()
  }
}

const entryScript = process.argv[1]
if (entryScript !== undefined && resolve(entryScript) === fileURLToPath(import.meta.url)) {
  void main()
}
export { createDocumentTracker, createTrackingClient } from './document-tracker.js'
