#Requires -Version 5.1
$ErrorActionPreference = 'Stop'
$secrets = Import-Module (Join-Path $PSScriptRoot 'api-transition-secrets.psm1') -Force -PassThru
$manager = Import-Module (Join-Path $PSScriptRoot 'api-transition-manager.psm1') -Force -PassThru -DisableNameChecking
& $manager {
    foreach ($version in @('v24.15.0','v24.22.0','v26.14.0','v26.15.1')) {
        if (-not (Test-TransitionNodeVersion $version)) { throw "Expected Node support for $version" }
    }
    foreach ($version in @('v24.14.9','v25.9.0','v26.13.9','v26.14.0-rc.1','v27.0.0','v26.14.invalid')) {
        if (Test-TransitionNodeVersion $version) { throw "Unexpected Node support for $version" }
    }
    if (Test-TransitionNodeVersion 'v24.22.0' -RequireNode26) { throw 'Node 24 accepted as the explicit Node 26 target' }
    if (-not (Test-TransitionNodeVersion 'v26.14.0' -RequireNode26)) { throw 'Node 26 target rejected' }
}

# Only ACL application is mocked. Use the real XML update and backup on disk.
& $secrets { function script:Protect-ApiTransitionPath {} }
$root = Join-Path $env:TEMP ('hb-transition-node-'+[Guid]::NewGuid().ToString('N'))
$root = [IO.Path]::GetFullPath($root)
[IO.Directory]::CreateDirectory($root) | Out-Null
$clientId = ConvertTo-SecureString 'desktop.apps.googleusercontent.com' -AsPlainText -Force
try {
    $xml = Join-Path $root 'api.xml'
    $backup = Join-Path $root 'backup'
    $source = '<service><env name="DATABASE_URL" value="postgres://synthetic@127.0.0.1/hb_test"/><executable>C:\Node 24\node.exe</executable><env name="GOOGLE_CLIENT_ID" value="web.apps.googleusercontent.com"/><env name="GOOGLE_CLIENT_SECRET" value="synthetic"/><env name="GOOGLE_REDIRECT_URI" value="http://127.0.0.1/callback"/></service>'
    [IO.File]::WriteAllText($xml,$source)
    $target = 'C:\Node 26 & tools\node.exe'
    Set-ApiDesktopOAuth -XmlPath $xml -ClientId $clientId -BackupDirectory $backup -NodeExecutable $target
    $current = Read-ApiServiceXml $xml
    if ($current.SelectSingleNode('/service/executable').InnerText -cne $target) { throw 'WinSW executable switch failed' }
    if ((Get-ApiServiceEnvironment $current).GOOGLE_CLIENT_ID -cne 'web.apps.googleusercontent.com') { throw 'Existing web OAuth configuration changed' }
    if ([IO.File]::ReadAllText((Join-Path $backup 'api.winsw.xml')) -cne $source) { throw 'Original Node 24 WinSW XML was not retained' }
} finally {
    $clientId.Dispose()
    if ($root.StartsWith(([IO.Path]::GetFullPath($env:TEMP).TrimEnd('\')+'\hb-transition-node-'),[StringComparison]::OrdinalIgnoreCase)) {
        Remove-Item -LiteralPath $root -Recurse -Force
    }
}
Write-Output 'API transition Node version and WinSW XML checks passed'
