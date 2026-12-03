#Requires -Version 5.1
#Requires -RunAsAdministrator
[CmdletBinding()]
param(
    [string]$Runtime = (Join-Path $env:ProgramData 'HasarBotu\runtime-20261011'),
    [string]$ReleaseDirectory = (Join-Path $env:ProgramData 'HasarBotu\desktop-releases')
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$repository = 'Josquexecute/HasarBotuV2'
$version = '0.1.106'
$sha256 = '16a9cdbbf947486ea81e81d0b262d922f655d8132b4595e9bcb206d724b09208'
# Immutable historical bridge for v0.1.106 only. New releases use the current signing policy.
$historicalSigner = '3A7E1AD05603F5870DB74ED835A05D38D3112B31'
$node = Join-Path $Runtime 'runtime\node.exe'
$publisher = Join-Path $Runtime 'services\api\tools\central-update-0.1.91\publish-desktop-release.mjs'
$current = Get-Content -LiteralPath (Join-Path $ReleaseDirectory 'latest.json') -Raw | ConvertFrom-Json
if ([version]$current.version -ge [version]$version) {
    if ($current.version -eq $version -and $current.sha256 -ine $sha256) { throw 'Bridge version hash mismatch' }
    Write-Output "Current office feed: $($current.version)"
    return
}
foreach ($file in @($node, $publisher)) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw 'Existing office publisher is unavailable' }
}
if ((Get-FileHash -LiteralPath (Join-Path $ReleaseDirectory ($current.sha256 + '.exe'))).Hash -ine $current.sha256) { throw 'Existing release is damaged' }
$release = Invoke-RestMethod -Uri "https://api.github.com/repos/$repository/releases/tags/v$version"
$assets = @($release.assets | Where-Object name -ceq 'HasarBotu-Kurulum.exe')
$url = "https://github.com/$repository/releases/download/v$version/HasarBotu-Kurulum.exe"
if ($release.draft -or $release.prerelease -or $release.tag_name -cne "v$version" -or $assets.Count -ne 1 -or
    $assets[0].digest -cne "sha256:$sha256" -or $assets[0].browser_download_url -cne $url) { throw 'Unexpected release' }
$stage = Join-Path $ReleaseDirectory ('bridge-0106-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $stage
Copy-Item -LiteralPath (Join-Path $ReleaseDirectory 'latest.json') -Destination (Join-Path $stage 'previous.json')
$installer = Join-Path $stage 'installer.exe'
$notes = Join-Path $stage 'notes.txt'
Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $installer
$auth = Get-AuthenticodeSignature -LiteralPath $installer
if ($auth.Status -ne 'Valid' -or !$auth.TimeStamperCertificate -or $auth.SignerCertificate.Thumbprint -cne $historicalSigner -or
    (Get-FileHash -LiteralPath $installer).Hash -ine $sha256 -or (Get-Item $installer).Length -ne $assets[0].size) { throw 'Signed bridge verification failed' }
[IO.File]::WriteAllText($notes, ($release.body -replace '(?s)<!--.*?-->', '').Trim(), [Text.UTF8Encoding]::new($false))
& $node $publisher $installer $ReleaseDirectory $version $notes
if ($LASTEXITCODE) { throw 'Office publication failed' }
$effective = Get-Content -LiteralPath (Join-Path $ReleaseDirectory 'latest.json') -Raw | ConvertFrom-Json
if ($effective.version -cne $version -or $effective.sha256 -ine $sha256) { throw 'Office verification failed' }
Write-Output "Office bridge ready: $version"
