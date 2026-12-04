import { lstat, open, opendir } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { z } from 'zod'

const restoreRecord = z.object({
  Status: z.literal('Verified'),
  VerifiedMembers: z.number().int().positive(),
  CiphertextHash: z.string().regex(/^[a-f0-9]{64}$/iu),
})

async function readBackupEvidence(path: string) {
  const info = await lstat(path)
  if (!info.isFile() || info.isSymbolicLink() || info.size > 65536 || !info.size) return null
  const handle = await open(path,'r')
  try {
    const record = Buffer.alloc(info.size)
    const read = await handle.read(record,0,record.length,0)
    const last = record.subarray(0,read.bytesRead).toString('utf8').trimEnd().split(/\r?\n/u).at(-1)
    if (!last || !restoreRecord.safeParse(JSON.parse(last.replace(/^\uFEFF/u,''))).success) return null
    return { verifiedAt: info.mtime.toISOString() }
  } finally { await handle.close() }
}

async function readStorageRoot(path: string) {
  const root = await opendir(path)
  try {
    await root.read()
    return { readable: true, checkedAt: new Date().toISOString() }
  } finally { await root.close() }
}

function sampled<T>(path: string | undefined, work: (configuredPath: string) => Promise<T>) {
  let cached: { expiry: number; value: Promise<T | null> } | undefined
  let pending = false
  return () => {
    if (!path || !isAbsolute(path)) return Promise.resolve(null)
    if (cached && cached.expiry > Date.now()) return cached.value
    if (pending) return Promise.resolve(null)
    pending = true
    const probe = work(path).catch(() => null).finally(() => { pending = false })
    let timer: ReturnType<typeof setTimeout>
    const deadline = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null),2000); timer.unref() })
    const value = Promise.race([probe,deadline]).finally(() => clearTimeout(timer))
    cached = { expiry: Date.now()+60000,value }
    return value
  }
}

export function createOfficeEvidenceLookup(env: NodeJS.ProcessEnv) {
  return {
    pCloud: sampled(env.HASARBOTU_DIAGNOSTICS_PCLOUD_ROOT,readStorageRoot),
    backups: sampled(env.HASARBOTU_DIAGNOSTICS_BACKUP_EVIDENCE,readBackupEvidence),
  }
}
