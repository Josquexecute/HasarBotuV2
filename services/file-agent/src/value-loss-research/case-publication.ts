import { randomUUID } from 'node:crypto'
import { caseFileChunkBytes, type CaseFileLocation } from '@hasarbotu/contracts'
import { CaseFilesError, type createCaseFileOperations } from '../case-files.js'
import { researchDigest } from './case-package.js'

type Transfers = Pick<ReturnType<typeof createCaseFileOperations>, 'upload' | 'finish'>
type ReadExisting = (location: CaseFileLocation, path: readonly string[], limit: number) => Promise<Buffer>

export function createResearchPublisher(operations: Transfers, readExisting: ReadExisting) {
  return async (location: CaseFileLocation, path: readonly string[], owner: string, bytes: Buffer, signal: AbortSignal) => {
    const upload = { id: randomUUID(), owner, size: bytes.length }
    try {
      for (let offset = 0; offset < bytes.length; offset += caseFileChunkBytes) {
        signal.throwIfAborted()
        await operations.upload(location, path, upload, offset, bytes.subarray(offset, offset + caseFileChunkBytes))
      }
      await operations.finish(location, path, upload, signal)
    } catch (error) {
      if (!(error instanceof CaseFilesError) || error.code !== 'file_exists'
        || researchDigest(await readExisting(location, path, bytes.length)) !== researchDigest(bytes)) throw error
    }
  }
}
