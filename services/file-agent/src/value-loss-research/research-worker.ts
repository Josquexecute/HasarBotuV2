import { parentPort, workerData } from 'node:worker_threads'
import type { ResearchJob } from './index.js'

async function run(job: ResearchJob) {
  if (job.kind === 'expert-report') {
    const { extractExpertReport } = await import('./report-pdf.js')
    return extractExpertReport(job.bytes, job.options)
  }
  const { verifyTsbValuation, researchTsbValuation } = await import('./tsb.js')
  if (job.kind === 'tsb-download') return researchTsbValuation(job.vehicle, job.period, job.capture)
  return verifyTsbValuation(job.vehicle, job.period, job.source)
}

try {
  parentPort?.postMessage({ result: await run(workerData as ResearchJob) })
} catch (error) {
  const code = error instanceof Error && /^report_[a-z_]+$/u.test(error.message) ? error.message : 'research_failed'
  parentPort?.postMessage({ error: code })
}
