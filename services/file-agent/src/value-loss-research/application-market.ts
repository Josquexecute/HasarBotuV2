import {
  parseManualListingUrl, valueLossMarketApprovalSchema, valueLossMarketCandidateSchema,
  type ValueLossMarketCandidate,
} from '@hasarbotu/contracts'
import type { z } from 'zod'
import { CaseFilesError } from '../case-files.js'
import { researchDigest } from './case-package.js'

type Approval = z.infer<typeof valueLossMarketApprovalSchema>
type Proof = { url: string; sha256: string; observedAt: string }
type Entry = ValueLossMarketCandidate & { approval?: Approval; evidenceSha256?: string }
type MarketFiles = {
  list(): Promise<readonly string[]>
  read(name: string): Promise<Buffer>
  save(name: string, bytes: Buffer): Promise<unknown>
}

export function applicationMarket(binding: { entryId: string; reportSha256: string; vehicleIndex: number }, files: MarketFiles) {
  const scope = 'aday-' + researchDigest(Buffer.from(
    [binding.entryId, binding.reportSha256, binding.vehicleIndex].join(':'),
  )).slice(0, 32) + '-'
  const id = (url: string) => {
    const item = parseManualListingUrl(url)
    if (!item) throw new CaseFilesError(422, 'research_capture_invalid')
    return item.provider + ':' + item.id
  }
  async function save(record: { candidate: ValueLossMarketCandidate } | { approval: Approval } | { proof: Proof }) {
    const bytes = Buffer.from(JSON.stringify(record))
    await files.save(scope + researchDigest(bytes) + '.json', bytes)
  }

  return {
    async saveCandidates(items: ValueLossMarketCandidate[], now: string) {
      const candidates = items.map(item => {
        id(item.url)
        if (item.observedAt && Date.parse(item.observedAt) > Date.parse(now) + 30_000) {
          throw new CaseFilesError(422, 'research_capture_invalid')
        }
        return { ...item, observedAt: item.observedAt ?? now }
      })
      for (const candidate of candidates) await save({ candidate })
    },
    async approve(approval: Approval) {
      id(approval.capture.url)
      await save({ approval })
    },
    async recordProof(proof: Proof) {
      id(proof.url)
      await save({ proof })
    },
    async list(): Promise<Entry[]> {
      const names = (await files.list()).filter(name => name.startsWith(scope) && /^[a-f0-9]{64}\.json$/u.test(name.slice(scope.length)))
      const candidates = new Map<string, ValueLossMarketCandidate>()
      const approvals = new Map<string, Approval>()
      const evidence = new Map<string, Proof>()
      for (const name of names.sort()) {
        const bytes = await files.read(name)
        if (name !== scope + researchDigest(bytes) + '.json') throw new CaseFilesError(409, 'research_capture_invalid')
        const record = JSON.parse(bytes.toString('utf8'))
        if (record.candidate) {
          const item = valueLossMarketCandidateSchema.parse(record.candidate)
          const key = id(item.url)
          const previous = candidates.get(key)
          if (!previous || (item.observedAt ?? '') > (previous.observedAt ?? '')) candidates.set(key, item)
        } else if (record.approval) {
          const item = valueLossMarketApprovalSchema.parse(record.approval)
          const key = id(item.capture.url)
          const previous = approvals.get(key)
          if (!previous || item.observedAt > previous.observedAt) approvals.set(key, item)
        } else if (record.proof) {
          const item: Proof = record.proof
          const key = id(item.url)
          const previous = evidence.get(key)
          if (!previous || item.observedAt > previous.observedAt) evidence.set(key, item)
        }
      }
      return [...new Set([...candidates.keys(), ...approvals.keys(), ...evidence.keys()])].map(key => {
        const approval = approvals.get(key)
        const proof = evidence.get(key)
        const item = candidates.get(key) ?? { url: approval?.capture.url ?? proof!.url, channel: 'operator' as const }
        return { ...item,
          ...(approval && (item.observedAt ?? '') <= approval.observedAt ? { approval } : {}),
          ...(proof ? { evidenceSha256: proof.sha256 } : {}),
        }
      })
    },
  }
}
