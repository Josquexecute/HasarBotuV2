import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { validatePublishedRelease } from './published-release.mjs'
import { assertPreviousVerification, publisherForPublishedTag, usesPinnedLegacyInstaller } from './release-signing-policy.mjs'

export function verifySignature(file, publisher) {
  const signTool = process.env.HASARBOTU_SIGNTOOL_PATH
  if (!signTool) throw new Error('Configure the Windows SDK SignTool path.')
  execFileSync(signTool, ['verify', '/pa', '/all', '/tw', resolve(file)], { windowsHide: true, timeout: 60_000 })
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; $s=Get-AuthenticodeSignature -LiteralPath $env:HB_VERIFY_FILE; if($s.Status -ne 'Valid' -or !$s.TimeStamperCertificate -or $s.SignerCertificate.Thumbprint -cne $env:HB_VERIFY_PUBLISHER){exit 1}"],
  { env: { ...process.env, HB_VERIFY_FILE: resolve(file), HB_VERIFY_PUBLISHER: publisher }, windowsHide: true, timeout: 60_000 })
}

export async function verifyPreviousRelease({ repository, api, run, candidateTag, transitionApproval }) {
  const latest = api('releases/latest')
  const publisher = publisherForPublishedTag(latest.tag_name)
  const tag = latest.tag_name
  const sha = api('commits/' + tag).sha
  const approved = validatePublishedRelease(latest, sha)
  const previous = { id: latest.id, tag, sha, ...approved }
  const pinnedLegacy = usesPinnedLegacyInstaller(previous, candidateTag, transitionApproval)
  const [verification] = JSON.parse(run('gh', ['run', 'list', '--repo', repository, '--workflow', 'verify-release.yml',
    '--event', 'release', '--branch', tag, '--commit', sha, '--limit', '1', '--json', 'databaseId']))
  if (!Number.isSafeInteger(verification?.databaseId)) assertPreviousVerification(undefined, tag, sha)
  const workflow = api('actions/runs/' + verification.databaseId)
  assertPreviousVerification(workflow, tag, sha)

  const curl = ['--disable', '--fail', '--silent', '--show-error', '--proto', '=https', '--proto-redir', '=https']
  const publicLatest = JSON.parse(run('curl.exe', [...curl, '--max-time', '30', 'https://api.github.com/repos/' + repository + '/releases/latest']))
  const publicApproved = validatePublishedRelease(publicLatest, sha)
  if (publicLatest.id !== latest.id || publicLatest.tag_name !== tag || JSON.stringify(publicApproved) !== JSON.stringify(approved)) {
    throw new Error('Public latest release differs from the verified stable release.')
  }
  const releaseUrl = 'https://github.com/' + repository + '/releases/download/' + tag + '/'
  const checksum = run('curl.exe', [...curl, '--location', '--max-time', '30', '--max-filesize', '90', releaseUrl + 'SHA256SUMS.txt'])
  if (checksum !== approved.sha256 + '  HasarBotu-Kurulum.exe') throw new Error('Previous public checksum mismatch.')
  const directory = await mkdtemp(join(tmpdir(), 'hasarbotu-previous-'))
  try {
    const installer = join(directory, 'previous.exe')
    run('curl.exe', [...curl, '--location', '--max-time', '300', '--max-filesize', String(approved.size), '--output', installer, releaseUrl + 'HasarBotu-Kurulum.exe'])
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(installer)) hash.update(chunk)
    if ((await stat(installer)).size !== approved.size || hash.digest('hex') !== approved.sha256) {
      throw new Error('Previous public installer SHA-256 or size mismatch.')
    }
    if (!pinnedLegacy) verifySignature(installer, publisher)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
  return { ...previous, verificationRun: workflow.id, attempt: workflow.run_attempt,
    verificationBasis: pinnedLegacy ? 'pinned-legacy-installer' : 'windows-authenticode' }
}
