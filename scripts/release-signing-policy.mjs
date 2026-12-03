import { compareReleaseVersions, parseReleaseVersion } from './release-notes.mjs'

export const activePublisher = '7DFD74E020F8AAAA36FDF0C7F65115029C837793'
export const legacyPublisher = '3A7E1AD05603F5870DB74ED835A05D38D3112B31'
export const lastLegacyVersion = '0.1.113'
export const timestampUrl = 'https://timestamp.sectigo.com'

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
