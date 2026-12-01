import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { desktopUpdateChannel } from './published-release.mjs'
import { compareReleaseVersions, readReleaseCommits, renderReleaseNotes } from './release-notes.mjs'

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REPOSITORY !== 'Josquexecute/HasarBotuV2') throw new Error('Release notes are prepared by the source repository GitHub workflow.')
const repository = process.env.GITHUB_REPOSITORY, sha = process.env.GITHUB_SHA
const version = JSON.parse(await readFile('apps/desktop/package.json', 'utf8')).version
function gh(args) { return execFileSync('gh', args, { windowsHide: true, encoding: 'utf8', maxBuffer: 2_000_000, stdio: ['ignore', 'pipe', 'pipe'] }) }
function api(route) { return JSON.parse(gh(['api', route])) }
if (api(`repos/${repository}/git/ref/heads/main`).object.sha !== sha) throw new Error('Main changed; the newer run must prepare the release.')
if (execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== sha) throw new Error('Checkout does not match the tested commit.')
const releases = api(`repos/${repository}/releases?per_page=100`)
const stable = releases.filter(r => !r.draft && !r.prerelease).sort((a, b) => compareReleaseVersions(b.tag_name, a.tag_name))
if (stable[0] && compareReleaseVersions(version, stable[0].tag_name) <= 0) throw new Error('Increase apps/desktop/package.json before preparing a new release.')
const baseline = JSON.parse(await readFile('.github/release-baseline.json', 'utf8'))
if (compareReleaseVersions(version, baseline.version) <= 0) throw new Error('Increase the desktop version beyond the existing distribution baseline.')
if (process.argv.includes('--preflight')) {
  console.log(JSON.stringify({ status: 'PASS', version, testedSource: sha }))
  process.exit(0)
}
const previous = stable.find(release => release.body?.includes(desktopUpdateChannel)) ?? stable[0]
const previousSha = previous ? execFileSync('git', ['rev-parse', `${previous.tag_name}^{commit}`], { encoding: 'utf8' }).trim() : baseline.sourceSha
let summary = ''
try { summary = await readFile(`.github/release-notes/${version}.md`, 'utf8') } catch (error) { if (error.code !== 'ENOENT') throw error }
const testSummary = JSON.parse(await readFile(join(process.env.RUNNER_TEMP, 'hasarbotu-release-checks/summary.json'), 'utf8'))
const generated = renderReleaseNotes(readReleaseCommits(previousSha, sha), { version, sourceSha: sha, previousSha, summary, testSummary,
  runUrl: `https://github.com/${repository}/actions/runs/${process.env.GITHUB_RUN_ID}` })
await writeFile(join(process.env.RUNNER_TEMP, 'hasarbotu-release-notes.md'), generated)
if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY, `v${version} için CI kontrolleri geçti. Kararlı yayını imzalama bilgisayarında \`node scripts/finalize-signed-release.mjs\` komutuyla tamamlayın.\n`, { flag: 'a' })
