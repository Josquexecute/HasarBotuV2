$ErrorActionPreference = 'Stop'
$target = 'hasarbotu-server'
$hostName = ssh -o BatchMode=yes $target hostname
if ($LASTEXITCODE -or !$hostName) { throw 'SSH unavailable' }
Write-Output "Server $hostName"
$source = Join-Path $PSScriptRoot '..\windows-service'
$files = @('office-control.ps1','local-storage.mjs','automatic-folder-discovery.mjs','configure-office.mjs','office-recheck.mjs','office.mjs')
$hashes = @{}
foreach ($file in $files) {
  $path = Join-Path $source $file
  if ($file.EndsWith('.mjs')) {
    node --check $path
    if ($LASTEXITCODE) { throw 'Invalid module' }
  }
  $hashes[$file] = (Get-FileHash -LiteralPath $path).Hash
}
function Invoke-ControlSetup([string]$script) {
  $payload = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
  ssh -o BatchMode=yes $target powershell.exe -NoProfile -NonInteractive -EncodedCommand $payload
  if ($LASTEXITCODE) { throw 'Server verification failed' }
}
$stage = [guid]::NewGuid().ToString('N')
$setup = '$stage="'+$stage+'";'+@'
$ProgressPreference='SilentlyContinue'
$ErrorActionPreference='Stop'
$dir=Join-Path $env:ProgramFiles 'HasarBotuControl'
'@
Invoke-ControlSetup ($setup + [Environment]::NewLine + @'
$service=Get-CimInstance Win32_Service -Filter "Name='hasarbotu-file-agent'"
$agent=$service.StartName.Replace('.\',"$env:COMPUTERNAME\")
$owner=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if (!(Test-Path -LiteralPath $dir)) {
  New-Item -ItemType Directory -Path $dir | Out-Null
  icacls.exe $dir /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' ($agent+':(OI)(CI)RX') ('*'+$owner+':(OI)(CI)F') | Out-Null
  if ($LASTEXITCODE) {throw 'ACL'}
  New-Item -ItemType Directory -Path "$dir\vault" | Out-Null
  icacls.exe "$dir\vault" /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' ('*'+$owner+':(OI)(CI)F') | Out-Null
  if ($LASTEXITCODE) {throw 'ACL'}
}
if (!(Test-Path "$dir\vault") -or (Test-Path "$dir\vault\busy")) { throw 'Busy or invalid target' }
foreach($path in $dir,"$dir\vault") {
  if ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Link' }
  if (!(Get-Acl -LiteralPath $path).AreAccessRulesProtected) {throw 'ACL'}
}
New-Item -ItemType Directory -Path "$dir\$stage" | Out-Null
'@)
$paths = @($files | ForEach-Object { Join-Path $source $_ })
scp -o BatchMode=yes -q @paths "hasarbotu-server:C:/Program Files/HasarBotuControl/$stage/"
if ($LASTEXITCODE) { throw 'Upload failed' }
$check = '$expected='''+($hashes | ConvertTo-Json -Compress)+''' | ConvertFrom-Json;'
Invoke-ControlSetup ($check + $setup + [Environment]::NewLine + @'
$from=Join-Path $dir $stage
$target=Join-Path $dir 'v1'
foreach($f in $expected.psobject.Properties) {
  if ((Get-FileHash -LiteralPath (Join-Path $from $f.Name)).Hash -ne $f.Value) {throw 'Checksum mismatch'}
}
if ((Test-Path "$dir\vault\busy") -or (Get-ChildItem -LiteralPath $target -Filter 'profile-*.json' -ErrorAction SilentlyContinue)) {throw 'Active storage profile or maintenance'}
$previous=Join-Path $dir "vault\version-$stage"
if (Test-Path $target) {
  if (!(Test-Path "$target\office.mjs") -or ((Get-Item -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint)) {throw 'Unexpected target'}
  [IO.Directory]::Move($target,$previous)
}
try { [IO.Directory]::Move($from,$target) }
catch { if (Test-Path $previous) { [IO.Directory]::Move($previous,$target) }; throw }
Write-Output 'Verified office control files'
'@)
