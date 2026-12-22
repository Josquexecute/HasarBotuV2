$ErrorActionPreference = 'Stop'
$client = Join-Path $env:LOCALAPPDATA 'Programs\HasarBotuOfficeControl'
$electron = Join-Path $PSScriptRoot '..\..\node_modules\electron\dist'
$resources = Join-Path $client 'resources\app'
if (!(Test-Path -LiteralPath "$electron\electron.exe")) { throw 'Electron runtime is missing.' }
if ((Test-Path -LiteralPath $client) -and !(Test-Path -LiteralPath "$resources\connection.cjs")) { throw 'Unexpected target directory.' }
New-Item -ItemType Directory -Path $resources -Force | Out-Null
Get-ChildItem -LiteralPath $electron | Copy-Item -Destination $client -Recurse -Force
foreach ($file in 'connection.cjs','main.cjs','preload.cjs','index.html','style.css','ui.js') {
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $resources -Force
}
[IO.File]::WriteAllText("$resources\package.json",'{"name":"hasarbotu-office-control","productName":"HasarBotu Ofis Kontrol","main":"main.cjs","version":"1.0.0"}')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'README.md') -Destination (Join-Path $client 'Kullanim.md') -Force
$shortcut = Join-Path ([environment]::GetFolderPath('Desktop')) 'HasarBotu Ofis Kontrol.lnk'
$link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
$link.TargetPath = "$client\electron.exe"
$link.WorkingDirectory = $client
$link.IconLocation = "$env:SystemRoot\System32\imageres.dll,109"
$link.Save()
Get-Item -LiteralPath $shortcut | Select-Object -ExpandProperty FullName
