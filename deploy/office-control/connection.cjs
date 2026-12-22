const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const run = promisify(execFile)
const host = 'hasarbotu-server'
module.exports = async function request(input) {
  const request = Buffer.from(JSON.stringify(input)).toString('base64')
  if (request.length > 2500) throw Error('Girdi çok uzun.')
  const script = [
    "$ErrorActionPreference='Stop'",
    "$ProgressPreference='SilentlyContinue'",
    "$env:DATABASE_URL=[Environment]::GetEnvironmentVariable('DATABASE_URL','Machine')",
    "$service=Get-CimInstance Win32_Service -Filter \"Name='hasarbotu-api'\"",
    "$xml=[IO.Path]::ChangeExtension($service.PathName.Trim('\"'),'xml')",
    "$node=([xml][IO.File]::ReadAllText($xml)).service.executable",
    "& $node 'C:\\Program Files\\HasarBotuControl\\v1\\office.mjs' '" + request + "'",
    "exit $LASTEXITCODE"
  ].join('\n')
  const { stdout } = await run(process.env.SystemRoot + '\\System32\\OpenSSH\\ssh.exe',
    ['-T','-o','BatchMode=yes','-o','ConnectTimeout=8','-o','StrictHostKeyChecking=yes','-o','ServerAliveInterval=20',host,
      'powershell.exe','-NoProfile','-NonInteractive','-EncodedCommand', Buffer.from(script,'utf16le').toString('base64')],
    { windowsHide:true, maxBuffer:512*1024 })
  return JSON.parse(Buffer.from(stdout.trim(),'base64').toString('utf8'))
}
