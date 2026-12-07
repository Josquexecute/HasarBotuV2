import { Worker } from 'node:worker_threads'
import type { extractExpertReport } from './report-pdf.js'
import type { TsbObservation, TsbPeriod, TsbSourceCapture, TsbVehicle, verifyTsbValuation, researchTsbValuation } from './tsb.js'
export { addMarketLink, evaluateSavedMarket, saveMarketCapture } from './market-store.js'
export { evaluateMarket, parseListingUrl } from './market.js'
export type { MarketObservation, MarketQuery, MarketVehicle } from './market.js'

type ReportOptions = NonNullable<Parameters<typeof extractExpertReport>[1]>
export type ResearchJob =
  | { kind: 'expert-report'; bytes: Uint8Array; options?: ReportOptions }
  | { kind: 'tsb'; vehicle: TsbVehicle; period: TsbPeriod; source?: TsbObservation }
  | { kind: 'tsb-download'; vehicle: TsbVehicle; period: TsbPeriod; capture?: TsbSourceCapture }
type Result = Awaited<ReturnType<typeof extractExpertReport | typeof verifyTsbValuation | typeof researchTsbValuation>>

/** File Agent research entry point. Callers supply authorized bytes and verified claim/source references. */
export function runValueLossResearch(job: ResearchJob): Promise<Result> {
  const size = job.kind === 'expert-report' ? job.bytes.byteLength : job.kind === 'tsb' ? job.source?.bytes.byteLength ?? 0 : 0
  if (size > 24 * 1024 * 1024) return Promise.reject(new Error('research_source_size_limit'))
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./research-worker.js', import.meta.url), {
      workerData: job, resourceLimits: { maxOldGenerationSizeMb: job.kind === 'expert-report' ? 256 : 512 },
    })
    let terminating = false
    const timer = setTimeout(() => {
      terminating = true
      reject(new Error('research_time_limit'))
      void worker.terminate().catch(() => undefined)
    }, 60_000)
    worker.once('message', (message: { result: Result } | { error: string }) => {
      if (terminating) return
      terminating = true
      clearTimeout(timer)
      void worker.terminate().then(() => {
        if ('result' in message) resolve(message.result)
        else reject(new Error(message.error))
      }, reject)
    })
    worker.once('error', () => { clearTimeout(timer); reject(new Error('research_worker_failed')) })
    worker.once('exit', () => {
      clearTimeout(timer)
      if (!terminating) reject(new Error('research_worker_exited'))
    })
  })
}
