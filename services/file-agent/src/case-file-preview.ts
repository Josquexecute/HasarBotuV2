import { basename, extname } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { CaseFolderPreview } from '@hasarbotu/contracts'
import type { Stats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'

const IMAGE_TYPES = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'], ['.gif', 'image/gif'], ['.bmp', 'image/bmp'], ['.avif', 'image/avif'],
])
const TEXT_TYPES = new Set(['.txt', '.csv', '.log', '.json', '.xml'])
const TEXT_LIMIT = 64 * 1024
const MEDIA_LIMIT = 20 * 1024 * 1024

function decodeText(bytes: Uint8Array, truncated: boolean) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: truncated }) }
  catch { return new TextDecoder('windows-1254').decode(bytes) }
}

type PreviewJob = { format: 'pdf'; page: number } | { format: 'docx' | 'xlsx' }
let activePreviews = 0

async function renderDocument(bytes: Buffer, job: PreviewJob): Promise<CaseFolderPreview> {
  if (activePreviews >= 2) throw new Error('Document preview capacity reached')
  const workerUrl = job.format === 'pdf' ? './case-folder-pdf-worker.js' : './case-folder-office-worker.js'
  const worker = new Worker(new URL(workerUrl, import.meta.url), {
    workerData: { ...job, bytes: Uint8Array.from(bytes) },
    // The worker is compiled JavaScript and does not need the parent process loaders.
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 128 },
  })
  activePreviews++
  try {
    return await new Promise<CaseFolderPreview>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Document preview timed out')), 12_000)
      const finish = () => clearTimeout(timeout)
      worker.once('message', (preview: CaseFolderPreview) => { finish(); resolve(preview) })
      worker.once('error', error => { finish(); reject(error) })
      worker.once('exit', () => { finish(); reject(new Error('Document preview did not finish')) })
  })
  } finally {
    await worker.terminate().finally(() => { activePreviews-- })
  }
}

export function previewPdfBytes(bytes: Buffer, page: number) {
  return renderDocument(bytes, { format: 'pdf', page })
}

export async function previewFolderFile(name: string, file: FileHandle, info: Stats, page = 1): Promise<CaseFolderPreview> {
  const extension = extname(basename(name)).toLowerCase()
  const mime = IMAGE_TYPES.get(extension)
  const text = TEXT_TYPES.has(extension)
  const pdf = extension === '.pdf'
  const office = extension === '.docx' || extension === '.xlsx'
  if ((!mime && !text && !pdf && !office) || (!text && info.size > MEDIA_LIMIT)) return { kind: 'unsupported' }

  const limit = text ? TEXT_LIMIT : MEDIA_LIMIT
  const buffer = Buffer.alloc(Math.min(info.size, limit) + 1)
  let offset = 0
  while (offset < buffer.length) {
    const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset)
    if (!bytesRead) break
    offset += bytesRead
  }
  const truncated = info.size > limit || offset > limit
  const bytes = buffer.subarray(0, Math.min(offset, limit))
  if (text) return { kind: 'text', text: decodeText(bytes, truncated), ...(truncated ? { truncated } : {}) }
  if (truncated) return { kind: 'unsupported' }
  if (pdf) return previewPdfBytes(bytes, page)
  if (office) return renderDocument(bytes, { format: extension === '.docx' ? 'docx' : 'xlsx' })
  return { kind: 'image', src: `data:${mime};base64,${bytes.toString('base64')}` }
}
