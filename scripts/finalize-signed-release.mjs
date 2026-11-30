import { execFileSync } from 'node:child_process'
import { readFile, mkdtemp, writeFile, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareReleaseAssets } from './release-artifacts.mjs'
import { validatePublishedRelease } from './published-release.mjs'

const repository = 'Josquexecute/HasarBotuV2'
const { version } = JSON.parse(await readFile('apps/desktop/package.json', 'utf8'))
const tag = 'v' + version
const run = (name, args) => execFileSync(name, args, { encoding: 'utf8', windowsHide: true }).trim()
const api = route => JSON.parse(run('gh', ['api', 'repos/' + repository + '/' + route]))
const sha = run('git', ['rev-parse', 'HEAD'])
if (run('git', ['status', '--porcelain', '--untracked-files=normal']) || api('commits/main').sha !== sha) {
  throw new Error('The signed candidate must be built from the clean current main commit.')
}
const draft = api('releases?per_page=100').find(item => item.tag_name === tag)
if (!draft?.draft || draft.prerelease || draft.target_commitish !== sha) throw new Error('Matching CI draft required.')
const runId = /https:\/\/github\.com\/Josquexecute\/HasarBotuV2\/actions\/runs\/(\d+)/.exec(draft.body)?.[1]
if (!runId) throw new Error('CI run reference missing.')
const workflow = api('actions/runs/' + runId)
if (!draft.body.includes('<!-- hasarbotu-source:' + sha + ' -->')) throw new Error('Draft source mismatch.')
if (workflow.conclusion !== 'success' || workflow.head_sha !== sha || workflow.head_branch !== 'main'
  || workflow.path !== '.github/workflows/desktop-release.yml') throw new Error('Successful main release checks required.')

// Package only after selecting the tested revision. The publisher never accepts a prebuilt installer.
try {
  await rename('apps/desktop/release/signed', 'apps/desktop/release/signed-preserved-' + Date.now())
} catch (error) { if (error.code !== 'ENOENT') throw error }
for (const args of [['run', 'build'], ['run', 'package:win:signed', '--workspace', '@hasarbotu/desktop']]) {
  execFileSync('cmd.exe', ['/d', '/c', 'npm', ...args], { stdio: 'inherit', windowsHide: true })
}
execFileSync(process.execPath, ['scripts/smoke-desktop-package.mjs', 'apps/desktop/release/signed/win-unpacked', '--central'], { stdio: 'inherit', windowsHide: true })
const stage = await mkdtemp(join(tmpdir(), 'hasarbotu-sign-'))
const installer = 'apps/desktop/release/signed/HasarBotu-Setup-' + version + '.exe'
const certificate = '3A7E1AD05603F5870DB74ED835A05D38D3112B31'
for (const file of [installer, 'apps/desktop/release/signed/win-unpacked/HasarBotu.exe']) {
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$s=Get-AuthenticodeSignature -LiteralPath $env:HB_VERIFY_FILE; if($s.Status -ne 'Valid' -or !$s.TimeStamperCertificate -or $s.SignerCertificate.Thumbprint -cne $env:HB_VERIFY_PUBLISHER){exit 1}"],
  { env: { ...process.env, HB_VERIFY_FILE: file, HB_VERIFY_PUBLISHER: certificate }, windowsHide: true })
}
const asset = await prepareReleaseAssets(installer, version, stage)
const notes = (await readFile('.github/release-notes/' + version + '.md', 'utf8')).trim()
const body = [notes, workflow.html_url, '<!-- hasarbotu-channel:win32-x64-api-v1 -->',
  '<!-- hasarbotu-source:' + sha + ' -->', '<!-- hasarbotu-artifact:' + asset.sha256 + ':' + asset.size + ' -->'].join('\n')
run('gh', ['release', 'upload', tag, asset.artifact, asset.checksum, '--repo', repository, '--clobber'])
const candidate = api('releases/' + draft.id)
if (run('git', ['status', '--porcelain']) || run('git', ['rev-parse', 'HEAD']) !== sha || !candidate.draft || candidate.target_commitish !== sha || api('commits/main').sha !== sha) throw new Error('Draft changed.')
validatePublishedRelease({ ...candidate, draft: false, body }, sha)
const request = join(stage, 'publication.json')
await writeFile(request, JSON.stringify({ tag_name: tag, draft: false, prerelease: false, body, target_commitish: sha }))
run('gh', ['api', '--method', 'PATCH', 'repos/' + repository + '/releases/' + draft.id, '--input', request])
const published = api('releases/latest')
if (published.tag_name !== tag) throw new Error('Published release is not latest.')
console.log(validatePublishedRelease(published, api('commits/' + tag).sha))
