const base = require('./package.json').build
const { createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const thumbprint = process.env.HASARBOTU_SIGNING_CERT_SHA1
const publisher = process.env.HASARBOTU_SIGNING_PUBLISHER
const timestamp = process.env.HASARBOTU_SIGNING_TIMESTAMP_URL
if (thumbprint?.toUpperCase() !== '7DFD74E020F8AAAA36FDF0C7F65115029C837793' || !publisher) throw new Error('The pinned office signing certificate and publisher are required')
const url = new URL(timestamp)
if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) throw new Error('An HTTPS RFC3161 timestamp URL without credentials is required')
if (process.env.CSC_IDENTITY_AUTO_DISCOVERY === 'false' || process.env.CSC_LINK || process.env.WIN_CSC_LINK || process.env.ELECTRON_BUILDER_OFFLINE === 'true') throw new Error('Signed packaging requires the explicitly selected Windows certificate store identity and online timestamping')
const resources = join(__dirname, 'build-resources')
const certificate = readFileSync(join(resources, 'HasarBotu-Office-Code-Signing.cer'))
if (createHash('sha256').update(certificate).digest('hex') !== 'dfdb74d49f485cf4edf346282e0cc7ca43feda7fb37780558b4526f405a42838') {
  throw new Error('Embedded office certificate SHA-256 mismatch')
}
const include = join(resources, 'office-trust.nsh')
const script = readFileSync(join(resources, 'office-certificate.ps1'), 'utf8').replaceAll('\r\n', '\n')
const scriptHash = createHash('sha256').update(script).digest('hex').toUpperCase()
if (!readFileSync(include, 'utf8').includes(`!define HB_TRUST_SCRIPT_SHA256 "${scriptHash}"`)) {
  throw new Error('Embedded office trust script SHA-256 mismatch')
}
module.exports = {
  ...base,
  forceCodeSigning: true,
  directories: { ...base.directories, output: 'release/signed' },
  nsis: { ...base.nsis, include },
  win: { ...base.win, signtoolOptions: { certificateSha1: thumbprint, certificateSubjectName: publisher,
    sign: '../../scripts/sign-desktop.cjs',
    signingHashAlgorithms: ['sha256'], rfc3161TimeStampServer: timestamp } },
}
