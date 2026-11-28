import { build } from 'esbuild'
import { cp, mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fieldAssetPath } from './field-portal-routes.mjs'

const privateWorker = process.argv.includes('--private')
const base = resolve('.local/field-edge')
const name = process.env.FIELD_WORKER_NAME
const origin = URL.parse(process.env.FIELD_PUBLIC_ORIGIN)
const serviceId = process.env.FIELD_OFFICE_API_SERVICE_ID
const domainLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const host = origin?.hostname.split('.') ?? []
if (privateWorker && (!name || !domainLabel.test(name) || host.length !== 4 || host[0] !== name
  || !domainLabel.test(host[1]) || host[2] !== 'workers' || host[3] !== 'dev' || origin?.port
  || origin?.protocol !== 'https:' || origin.origin !== process.env.FIELD_PUBLIC_ORIGIN
  || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(serviceId ?? ''))) {
  throw new Error('Private field edge requires FIELD_WORKER_NAME, its exact HTTPS workers.dev hostname as FIELD_PUBLIC_ORIGIN, and FIELD_OFFICE_API_SERVICE_ID.')
}
await mkdir(base, { recursive: true })
const output = privateWorker ? await mkdtemp(join(base, 'private-')) : join(base, 'site')
await mkdir(output, { recursive: true })
await build({
  entryPoints: [privateWorker ? 'deploy/cloudflare/field-portal-private-worker.mjs' : 'deploy/cloudflare/field-portal-worker.mjs'],
  outfile: join(output, '_worker.js'),
  bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: privateWorker,
})
if (privateWorker) {
  const assets = join(output, 'assets')
  await Promise.all(['brand', 'assets'].map(directory => mkdir(join(assets, directory), { recursive: true })))
  const files = (await readdir('dist/assets', { withFileTypes: true }))
    .filter(entry => entry.isFile() && fieldAssetPath.test('/assets/' + entry.name))
  await Promise.all([
    ...files.map(file => cp(join('dist/assets', file.name), join(assets, 'assets', file.name))),
    cp('dist/field.html', join(assets, 'field.html')),
    cp('dist/brand/logo-mark.svg', join(assets, 'brand/logo-mark.svg')),
  ])
  await writeFile(join(output, 'wrangler.json'), JSON.stringify({
    name, main: '_worker.js', compatibility_date: '2026-11-28', workers_dev: true, preview_urls: false,
    vars: { PUBLIC_ORIGIN: origin.origin },
    assets: { directory: 'assets', binding: 'ASSETS', run_worker_first: true, html_handling: 'none' },
    vpc_services: [{ binding: 'OFFICE_API', service_id: serviceId }],
  }, null, 2))
  console.log('Private field edge bundle ready:', output)
  process.exit(0)
}
await writeFile(join(output, '_routes.json'), JSON.stringify({ version: 1, include: ['/*'], exclude: [] }))
await writeFile(join(output, 'index.html'), '<!doctype html><html lang="tr"><meta charset="utf-8"><title>HasarBotu</title><p>Saha portalı şu anda kullanılamıyor. Lütfen daha sonra tekrar deneyin.</p></html>')
console.log('Public field edge bundle ready:', output)
