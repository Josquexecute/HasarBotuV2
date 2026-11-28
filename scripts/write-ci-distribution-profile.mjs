import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseOfficeConnection } from '../apps/desktop/dist/main/office-connection.js'
if (!process.env.RUNNER_TEMP || !process.env.GITHUB_ENV) throw new Error('GitHub runner configuration is missing.')
const mode = process.env.HASARBOTU_DISTRIBUTION_NETWORK || 'office'
if (!['office', 'https'].includes(mode)) throw new Error('Invalid HASARBOTU_DISTRIBUTION_NETWORK.')
const central = mode === 'https'
const requiredVariables = ['HASARBOTU_OFFICE_API_ORIGIN', ...(central ? ['HASARBOTU_OFFICE_REMOTE_ORIGIN']
  : ['HASARBOTU_OFFICE_LAN_HOSTNAME', 'HASARBOTU_OFFICE_CA_CERTIFICATE'])]
const missingVariables = requiredVariables.filter(name => !process.env[name]?.trim())
if (missingVariables.length) {
  const source = central ? 'the existing profile identity and the authenticated public HTTPS endpoint' : "the office server's v2 client-profile.json"
  throw new Error(`Missing GitHub Actions repository variables: ${missingVariables.join(', ')}. Configure Settings > Secrets and variables > Actions > Variables from ${source}.`)
}
const configuration = parseOfficeConnection(central ? { schemaVersion: 3,
  apiOrigin: process.env.HASARBOTU_OFFICE_API_ORIGIN, remoteOrigin: process.env.HASARBOTU_OFFICE_REMOTE_ORIGIN,
} : { schemaVersion: 2,
  apiOrigin: process.env.HASARBOTU_OFFICE_API_ORIGIN, lanHostname: process.env.HASARBOTU_OFFICE_LAN_HOSTNAME,
  httpsPort: Number(process.env.HASARBOTU_OFFICE_HTTPS_PORT || 8443), discoveryPort: Number(process.env.HASARBOTU_OFFICE_DISCOVERY_PORT || 43110),
  caCertificate: process.env.HASARBOTU_OFFICE_CA_CERTIFICATE,
  ...(process.env.HASARBOTU_OFFICE_REMOTE_ORIGIN ? { remoteOrigin: process.env.HASARBOTU_OFFICE_REMOTE_ORIGIN } : {}) })
const path = join(process.env.RUNNER_TEMP, 'hasarbotu-office-connection.json')
await writeFile(path, JSON.stringify(configuration))
await writeFile(process.env.GITHUB_ENV, 'HASARBOTU_DISTRIBUTION_PROFILE=' + path + '\n', { flag: 'a' })
