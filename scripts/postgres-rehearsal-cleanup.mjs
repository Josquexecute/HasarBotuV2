import { setTimeout as delay } from 'node:timers/promises'

export async function stopPostgresRehearsalCluster(cluster, runPgCtl, {
  waitMs = 120_000,
  pollMs = 250,
} = {}) {
  const { bin, data, started } = cluster
  const deadline = performance.now() + waitMs
  if (!started) {
    // A timed-out launch can still be creating postmaster.pid. Exit 3 from
    // status during that interval is not proof that startup has ended.
    while (runPgCtl(bin, ['-D', data, 'status'], [0, 3]) === 3) {
      const remaining = deadline - performance.now()
      if (remaining <= 0) {
        throw new Error('PostgreSQL startup outcome could not be confirmed: ' + data)
      }
      await delay(Math.min(pollMs, remaining))
    }
  }
  runPgCtl(bin, ['-D', data, '-m', 'fast', '-w', '-t', '60', 'stop'])
}
