import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('Windows validates the pinned public certificate and rejects changed bytes and expired dates', { skip: process.platform !== 'win32' }, () => {
  const directory = 'apps/desktop/build-resources'
  const cert = readFileSync(directory + '/HasarBotu-Office-Code-Signing.cer')
  const changed = Buffer.from(cert)
  changed[changed.length - 1] ^= 1
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
    '$ErrorActionPreference = "Stop"',
    '. ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path (Get-Location) "apps/desktop/build-resources/office-certificate.ps1"))))',
    '$cert = Read-OfficeCertificate ([Convert]::FromBase64String($env:HB_VALID_CERT)) ([datetime]"2027-01-01T00:00:00Z")',
    'if ($cert.Thumbprint -cne "7DFD74E020F8AAAA36FDF0C7F65115029C837793") { exit 2 }',
    'try { Read-OfficeCertificate ([Convert]::FromBase64String($env:HB_CHANGED_CERT)) | Out-Null; exit 3 } catch { if ($_.Exception.Message -ne "CERTIFICATE_SHA256_MISMATCH") { throw } }',
    'foreach ($date in @("2026-12-02T20:51:12Z", "2031-12-02T21:01:14Z")) { try { Read-OfficeCertificate $cert.RawData ([datetime]$date) | Out-Null; exit 4 } catch { if ($_.Exception.Message -ne "CERTIFICATE_OUTSIDE_VALIDITY_PERIOD") { throw } } }',
    'exit 0',
  ].join('; ')], {
    env: { ...process.env, HB_VALID_CERT: cert.toString('base64'), HB_CHANGED_CERT: changed.toString('base64') },
    encoding: 'utf8', windowsHide: true,
  })
  assert.equal(result.status, 0, result.stderr)
})

const compiler = process.env.HASARBOTU_TEST_MAKENSIS
test('silent NSIS requires existing machine trust and rejects changed certificate bytes', {
  skip: process.platform !== 'win32' || !compiler,
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'hasarbotu-cert-nsis-'))
  try {
    const resources = join(root, 'resources')
    mkdirSync(resources)
    for (const file of ['office-trust.nsh', 'office-certificate.ps1', 'HasarBotu-Office-Code-Signing.cer']) {
      copyFileSync(join('apps/desktop/build-resources', file), join(resources, file))
    }
    const input = join(root, 'fixture.nsi')
    const output = join(root, 'fixture.exe')
    writeFileSync(input, '\uFEFF' + [
      'Unicode true', 'RequestExecutionLevel user', 'Name "HasarBotu certificate test"',
      `OutFile "${output}"`, `!include "${join(resources, 'office-trust.nsh')}"`,
      'Function .onInit', '!insertmacro customInit', 'FunctionEnd',
      'Section', 'SetErrorLevel 91', 'SectionEnd',
    ].join('\r\n'))
    const trust = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
      "$id = '7DFD74E020F8AAAA36FDF0C7F65115029C837793'",
      'if ((Test-Path "Cert:/LocalMachine/Root/$id") -and !(Test-Path "Cert:/CurrentUser/Disallowed/$id") -and !(Test-Path "Cert:/LocalMachine/Disallowed/$id")) { exit 91 }',
      'exit 1',
    ].join('; ')], { windowsHide: true, encoding: 'utf8' })
    assert.ok([1, 91].includes(trust.status), trust.stderr)
    const run = expected => {
      const build = spawnSync(compiler, ['/V2', input], { windowsHide: true, encoding: 'utf8', timeout: 15_000 })
      assert.equal(build.status, 0, build.stdout + build.stderr)
      const install = spawnSync(output, ['/S'], { windowsHide: true, timeout: 15_000 })
      assert.equal(install.status, expected, String(install.error ?? ''))
    }
    run(trust.status)
    const file = join(resources, 'HasarBotu-Office-Code-Signing.cer')
    const altered = readFileSync(file)
    altered[altered.length - 1] ^= 1
    writeFileSync(file, altered)
    run(1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
