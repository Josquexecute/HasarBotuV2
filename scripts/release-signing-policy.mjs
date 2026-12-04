import { compareReleaseVersions, parseReleaseVersion } from './release-notes.mjs'

export const activePublisher = '7DFD74E020F8AAAA36FDF0C7F65115029C837793'
export const legacyPublisher = '3A7E1AD05603F5870DB74ED835A05D38D3112B31'
export const lastLegacyVersion = '0.1.113'
export const timestampUrl = 'https://timestamp.sectigo.com'

// The last installer issued before the publisher change. These pins identify the
// historical bytes independently of the signing machine's legacy root store.
const legacyInstaller = Object.freeze({
  id: 465961543,
  tag: 'v0.1.113',
  sha: 'b5bf449caf2d889ef915bf03e23fbd90df6ce9a0',
  assetId: 821167627,
  checksumAssetId: 821169059,
  size: 113086808,
  sha256: 'c6739f3172bd548b5a94cc0a812ea2ffdc4a6d8bf494ced1f1bc4218b47709a3',
})

export function usesPinnedLegacyInstaller(previous, candidateTag, approval) {
  if (!candidateTag || approval !== candidateTag) return false
  const version = parseReleaseVersion(candidateTag)
  return candidateTag === 'v' + version && compareReleaseVersions(version, lastLegacyVersion) > 0
    && Object.entries(legacyInstaller).every(([key, value]) => previous[key] === value)
}

export function publisherForPublishedTag(tag) {
  const version = parseReleaseVersion(tag)
  if (tag !== 'v' + version) throw new Error('Expected a canonical stable tag.')
  return compareReleaseVersions(version, lastLegacyVersion) <= 0 ? legacyPublisher : activePublisher
}

export function assertPreviousVerification(run, tag, sha) {
  if (!run || run.event !== 'release' || run.path !== '.github/workflows/verify-release.yml'
    || run.head_branch !== tag || run.head_sha !== sha || run.status !== 'completed'
    || run.conclusion !== 'success') {
    throw new Error('Previous stable release verification is missing, pending or unsuccessful: ' + tag)
  }
}
