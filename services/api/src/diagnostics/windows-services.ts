import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'

const execute = promisify(execFile)
const hostSchema = z.object({
  services: z.array(z.object({
    name: z.string().regex(/^hasarbotu-[a-z0-9-]{1,45}$/u),
    state: z.enum(['Running','Stopped','StartPending','StopPending','ContinuePending','PausePending','Paused']),
  })).max(100),
  dailyBackup: z.object({
    lastRun: z.iso.datetime(),
    lastResult: z.number().int(),
  }).nullable(),
})

const command = [
  "$ErrorActionPreference='Stop'",
  "$services=@(Get-Service -Name 'hasarbotu-*' | ForEach-Object { @{name=$_.Name.ToLowerInvariant();state=$_.Status.ToString()} })",
  "$dailyBackup=$null",
  "try { $task=Get-ScheduledTaskInfo -TaskPath ([string][char]92) -TaskName 'HasarBotu-Office-Daily-Backup' -ErrorAction Stop; if ($task.LastRunTime.Year -ge 2000) { $dailyBackup=@{lastRun=$task.LastRunTime.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ');lastResult=$task.LastTaskResult} } } catch {}",
  "ConvertTo-Json -Compress -Depth 4 -InputObject @{services=$services;dailyBackup=$dailyBackup}",
].join('; ')

export function createWindowsHostLookup() {
  let cached: { expires: number; result: Promise<z.infer<typeof hostSchema> | null> } | undefined
  return async () => {
    if (process.platform !== 'win32') return null
    if (cached && cached.expires > Date.now()) return cached.result
    const executable = join(process.env.SystemRoot ?? 'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe')
    const result = execute(executable,['-NoProfile','-NonInteractive','-Command',command],
      { timeout: 3500,windowsHide: true,maxBuffer: 16384 })
      .then(({ stdout }) => hostSchema.parse(JSON.parse(stdout.trim())))
      .catch(() => null)
    cached = { expires: Date.now()+30000,result }
    return result
  }
}
