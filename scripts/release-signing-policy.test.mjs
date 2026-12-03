import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { verifyPreviousRelease } from './verify-previous-release.mjs'
import { activePublisher, publisherForPublishedTag, assertPreviousVerification } from './release-signing-policy.mjs'

test('historical publisher is bounded by the last legacy stable release', () => {
  assert.equal(publisherForPublishedTag('v0.1.106'), '3A7E1AD05603F5870DB74ED835A05D38D3112B31')
  assert.equal(publisherForPublishedTag('v0.1.113'), '3A7E1AD05603F5870DB74ED835A05D38D3112B31')
  assert.equal(publisherForPublishedTag('v0.1.114'), activePublisher)
  assert.equal(publisherForPublishedTag('v1.0.0'), activePublisher)
  assert.throws(() => publisherForPublishedTag('v0.1.113-beta'))
})

test('only the latest successful verification for the exact release tag and commit permits publication', () => {
  const sha = 'a'.repeat(40), tag = 'v0.1.113'
  const run = { event: 'release', path: '.github/workflows/verify-release.yml', head_branch: tag, head_sha: sha,
    status: 'completed', conclusion: 'success' }
  assert.doesNotThrow(() => assertPreviousVerification(run, tag, sha))
  for (const invalid of [undefined, { ...run, status: 'queued' }, { ...run, status: 'in_progress' },
    { ...run, conclusion: 'failure' }, { ...run, conclusion: 'cancelled' }, { ...run, conclusion: 'skipped' },
    { ...run, head_branch: 'v0.1.112' }, { ...run, head_sha: 'b'.repeat(40) },
    { ...run, event: 'push' }, { ...run, path: '.github/workflows/desktop-release.yml' }]) {
    assert.throws(() => assertPreviousVerification(invalid, tag, sha))
  }
})


test('a pending or failed previous release blocks before any public download', async () => {
  const tag = 'v0.1.113', sha = 'a'.repeat(40), digest = 'b'.repeat(64)
  const checksum = digest + '  HasarBotu-Kurulum.exe\n'
  const latest = { tag_name: tag, body: [
    '<!-- hasarbotu-channel:win32-x64-api-v1 -->',
    `<!-- hasarbotu-source:${sha} -->`,
    `<!-- hasarbotu-artifact:${digest}:100 -->`,
  ].join('\n'), assets: [
    { name: 'HasarBotu-Kurulum.exe', size: 100, digest: 'sha256:' + digest },
    { name: 'SHA256SUMS.txt', size: checksum.length, digest: 'sha256:' + createHash('sha256').update(checksum).digest('hex') },
  ] }
  for (const workflow of [{ status: 'in_progress', conclusion: null }, { status: 'completed', conclusion: 'failure' }]) {
    const responses = {
      'releases/latest': latest,
      ['commits/' + tag]: { sha },
      'actions/runs/123': { event: 'release', head_branch: tag, head_sha: sha,
        path: '.github/workflows/verify-release.yml', ...workflow },
    }
    await assert.rejects(verifyPreviousRelease({
      repository: 'example/desktop',
      api: endpoint => responses[endpoint],
      run: (program, args) => {
        assert.equal(program, 'gh')
        assert.ok(args.includes(tag) && args.includes(sha))
        return '[{"databaseId":123}]'
      },
    }), /Previous stable release verification/)
  }
})
