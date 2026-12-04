import assert from 'node:assert/strict'
import test from 'node:test'
import { stopPostgresRehearsalCluster } from './postgres-rehearsal-cleanup.mjs'

const cluster = { bin: 'fixture-bin', data: 'fixture-data', started: false }

test('stops a cluster that appears after the start timeout', async () => {
  const calls = []
  let statusCount = 0
  await stopPostgresRehearsalCluster(cluster, (bin, args, accepted = [0]) => {
    assert.equal(bin, cluster.bin)
    assert.deepEqual(args.slice(0, 2), ['-D', cluster.data])
    const command = args.at(-1)
    calls.push(command)
    const status = command === 'status' && ++statusCount < 3 ? 3 : 0
    assert.ok(accepted.includes(status))
    if (command === 'stop') assert.deepEqual(args.slice(2), ['-m', 'fast', '-w', '-t', '60', 'stop'])
    return status
  }, { waitMs: 1000, pollMs: 1 })
  assert.deepEqual(calls, ['status', 'status', 'status', 'stop'])
})

test('reports unresolved startup without stopping an unconfirmed cluster', async () => {
  await assert.rejects(stopPostgresRehearsalCluster(cluster, (_bin, args) => {
    assert.equal(args.at(-1), 'status')
    return 3
  }, { waitMs: 0 }), /startup outcome could not be confirmed/)
})

test('stops a ready cluster directly and propagates a stop failure', async () => {
  const failure = new Error('synthetic stop timeout')
  await assert.rejects(stopPostgresRehearsalCluster({ ...cluster, started: true }, (_bin, args) => {
    assert.equal(args.at(-1), 'stop')
    throw failure
  }), failure)
})
