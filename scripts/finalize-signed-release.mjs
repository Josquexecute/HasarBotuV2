import { execFileSync } from 'node:child_process'
import { readFile, mkdtemp, writeFile, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { prepareReleaseAssets, validateDraftUpdate } from './release-artifacts.mjs'
import { desktopUpdateChannel, validatePublishedRelease } from './published-release.mjs'
import { compareReleaseVersions, mergeReleaseNotes, parseReleaseVersion } from './release-notes.mjs'

const repository = 'Josquexecute/HasarBotuV2'
const version = parseReleaseVersion(JSON.parse(await readFile('apps/desktop/package.json', 'utf8')).version)
const tag = 'v' + version
const certificate = '7DFD74E020F8AAAA36FDF0C7F65115029C837793'
const signerMarker = `<!-- hasarbotu-signer:${certificate} -->`
const run = (name, args) => execFileSync(name, args, { encoding: 'utf8', windowsHide: true }).trim()
const api = route => JSON.parse(run('gh', ['api', 'repos/' + repository + '/' + route]))
const sha = run('git', ['rev-parse', 'HEAD'])
if (run('git', ['status', '--porcelain', '--untracked-files=normal']) || api('commits/main').sha !== sha) {
  throw new Error('The signed candidate must be built from the clean current main commit.')
}
const [{ databaseId: runId } = {}] = JSON.parse(run('gh', ['run', 'list', '--repo', repository, '--workflow', 'desktop-release.yml',
  '--branch', 'main', '--commit', sha, '--status', 'success', '--limit', '1', '--json', 'databaseId']))
if (!runId) throw new Error('Successful desktop release checks for this main commit are required.')
const workflow = api('actions/runs/' + runId)
if (workflow.conclusion !== 'success' || workflow.head_sha !== sha || workflow.head_branch !== 'main'
  || workflow.path !== '.github/workflows/desktop-release.yml') throw new Error('Successful main release checks required.')
const stage = await mkdtemp(join(tmpdir(), 'hasarbotu-sign-'))
run('gh', ['run', 'download', String(runId), '--repo', repository,
  '--name', 'signed-release-notes-' + workflow.run_attempt, '--dir', stage])
const notes = (await readFile(join(stage, 'hasarbotu-release-notes.md'), 'utf8')).trim()
if (!notes.startsWith(`## HasarBotu ${version}\n`) || !notes.includes(workflow.html_url)
  || !notes.endsWith(`<!-- hasarbotu-source:${sha} -->`)) throw new Error('CI release notes do not match the tested version and commit.')
function ensureCurrentVersion(releases) {
  const stable = releases.filter(item => !item.draft && !item.prerelease)
  if (stable.some(item => compareReleaseVersions(item.tag_name, version) >= 0)) {
    throw new Error('The signed release version must be newer than every published stable desktop version.')
  }
  if (!stable.some(item => item.body?.split(/\r?\n/).includes(signerMarker))
    && process.env.HASARBOTU_APPROVE_SIGNER_TRANSITION !== tag) {
    throw new Error(`Explicit first-release signer transition approval is required for ${tag}.`)
  }
}
const listReleases = () => JSON.parse(run('gh', ['api', '--paginate', '--slurp', 'repos/' + repository + '/releases?per_page=100'])).flat()
const initialReleases = listReleases()
ensureCurrentVersion(initialReleases)
const initialDraft = initialReleases.find(item => item.tag_name === tag)
validateDraftUpdate(initialDraft, { version, sourceSha: sha })
function ensureTagMatches() {
  const existingTag = run('git', ['ls-remote', '--tags', `https://github.com/${repository}.git`, `refs/tags/${tag}`, `refs/tags/${tag}^{}`])
  if (existingTag && existingTag.split('\n').at(-1).split(/\s/)[0] !== sha) throw new Error('The release tag points to a different commit.')
}
ensureTagMatches()

function verifySignature(file) {
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$s=Get-AuthenticodeSignature -LiteralPath $env:HB_VERIFY_FILE; if($s.Status -ne 'Valid' -or !$s.TimeStamperCertificate -or $s.SignerCertificate.Thumbprint -cne $env:HB_VERIFY_PUBLISHER){exit 1}"],
  { env: { ...process.env, HB_VERIFY_FILE: file, HB_VERIFY_PUBLISHER: certificate }, windowsHide: true })
}
const uploadedInstaller = initialDraft?.assets.find(item => item.name === 'HasarBotu-Kurulum.exe')
let installer = 'apps/desktop/release/signed/HasarBotu-Setup-' + version + '.exe'
if (uploadedInstaller) {
  installer = join(stage, 'resume', 'HasarBotu-Kurulum.exe')
  run('gh', ['release', 'download', tag, '--repo', repository, '--pattern', basename(installer), '--dir', join(stage, 'resume')])
} else {
  // A first publication always builds from the tested revision.
  try {
    await rename('apps/desktop/release/signed', 'apps/desktop/release/signed-preserved-' + Date.now())
  } catch (error) { if (error.code !== 'ENOENT') throw error }
  for (const args of [['run', 'build'], ['run', 'package:win:signed', '--workspace', '@hasarbotu/desktop']]) {
    execFileSync('cmd.exe', ['/d', '/c', 'npm', ...args], { stdio: 'inherit', windowsHide: true })
  }
  execFileSync(process.execPath, ['scripts/smoke-desktop-package.mjs', 'apps/desktop/release/signed/win-unpacked', '--central'], { stdio: 'inherit', windowsHide: true })
  verifySignature('apps/desktop/release/signed/win-unpacked/HasarBotu.exe')
}
verifySignature(installer)
const asset = await prepareReleaseAssets(installer, version, stage)
const provenance = `<!-- hasarbotu-source:${sha} -->\n<!-- hasarbotu-artifact:${asset.sha256}:${asset.size} -->`
if (uploadedInstaller && (uploadedInstaller.digest !== 'sha256:' + asset.sha256 || !initialDraft.body.includes(provenance))) {
  throw new Error('The uploaded signed installer does not match the verified draft.')
}
const approvedNotes = [notes, desktopUpdateChannel, signerMarker, '<!-- hasarbotu-artifact:' + asset.sha256 + ':' + asset.size + ' -->'].join('\n')
function ensureCurrentMain() {
  if (run('git', ['status', '--porcelain']) || run('git', ['rev-parse', 'HEAD']) !== sha || api('commits/main').sha !== sha) {
    throw new Error('Main changed after CI or signing.')
  }
}
ensureCurrentMain()
const releases = listReleases()
ensureCurrentVersion(releases)
ensureTagMatches()
let draft = releases.find(item => item.tag_name === tag)
validateDraftUpdate(draft, { version, sourceSha: sha })
const request = join(stage, 'publication.json')
async function writeRelease(method, endpoint, data) {
  await writeFile(request, JSON.stringify(data))
  return JSON.parse(run('gh', ['api', '--method', method, 'repos/' + repository + '/' + endpoint, '--input', request]))
}
draft ??= await writeRelease('POST', 'releases', { tag_name: tag, target_commitish: sha, name: 'HasarBotu ' + version,
  body: mergeReleaseNotes('', 'İmzalı kurulum paketi yükleniyor ve doğrulanıyor.\n\n' + provenance), draft: true, prerelease: true })
if (draft.id !== initialDraft?.id && initialDraft) throw new Error('The signed release draft changed.')
if (!draft.assets.some(item => item.name === basename(asset.artifact))) {
  if (initialDraft) draft = await writeRelease('PATCH', 'releases/' + draft.id, {
    body: mergeReleaseNotes(draft.body, 'İmzalı kurulum paketi yükleniyor ve doğrulanıyor.\n\n' + provenance),
  })
  run('gh', ['release', 'upload', tag, asset.artifact, '--repo', repository])
}
if (!draft.assets.some(item => item.name === basename(asset.checksum))) run('gh', ['release', 'upload', tag, asset.checksum, '--repo', repository])
const candidate = api('releases/' + draft.id)
validateDraftUpdate(candidate, { version, sourceSha: sha })
const body = mergeReleaseNotes(candidate.body, approvedNotes)
validatePublishedRelease({ ...candidate, draft: false, prerelease: false, body }, sha)
ensureCurrentMain()
ensureCurrentVersion(listReleases())
ensureTagMatches()
await writeRelease('PATCH', 'releases/' + draft.id, { tag_name: tag, draft: false, prerelease: false, body, target_commitish: sha, make_latest: 'true' })
const published = api('releases/latest')
if (published.tag_name !== tag) throw new Error('Published release is not latest.')
console.log(validatePublishedRelease(published, api('commits/' + tag).sha))
