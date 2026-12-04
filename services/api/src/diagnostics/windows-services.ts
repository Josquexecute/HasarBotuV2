import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'

const execute = promisify(execFile)
const windowsServicesSchema = z.array(z.object({
  name: z.string().regex(/^hasarbotu-[a-z0-9-]{1,45}$/u),
  state: z.enum(['Running','Stopped','StartPending','StopPending','ContinuePending','PausePending','Paused']),
})).max(100)

export function createWindowsServiceLookup() {
  let cached: { expires: number; result: Promise<z.infer<typeof windowsServicesSchema> | null> } | undefined
  return async () => {
    if (process.platform !== 'win32') return null
    if (cached && cached.expires > Date.now()) return cached.result
    const executable = join(process.env.SystemRoot ?? 'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe')
    const result = execute(executable,['-NoProfile','-NonInteractive','-Command',
      "$ErrorActionPreference='Stop'; ConvertTo-Json -Compress -InputObject @(Get-Service -Name 'hasarbotu-*' | ForEach-Object { @{name=$_.Name.ToLowerInvariant();state=$_.Status.ToString()} })"
    ],{ timeout: 3500,windowsHide: true,maxBuffer: 16384 })
      .then(({ stdout }) => windowsServicesSchema.parse(JSON.parse(stdout.trim())))
      .catch(() => null)
    cached = { expires: Date.now()+30000,result }
    return result
  }
}
