#Requires -Version 5.1
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'start-office-server.ps1')

$script:checks = 0
function Assert-True([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw "FAIL: $Message" }
    $script:checks++
}
function Reset-Fixture {
    $script:events = [Collections.Generic.List[string]]::new()
    $script:services = @{}
    $script:responses = [Collections.Generic.Queue[object]]::new()
    $script:responses.Enqueue(@{ status = 'ok' })
    $script:responses.Enqueue(@{ status = 'ok' })
    $script:responses.Enqueue(@{ status = 'ok' })
    $script:stopApiOnHttps = $false
    foreach ($name in @('postgresql-x64-17', 'Tailscale', 'hasarbotu-api', 'hasarbotu-field-portal', 'hasarbotu-lan-https', 'hasarbotu-file-agent', 'hasarbotu-folder-discovery')) {
        $service = [pscustomobject]@{ Name = $name; Status = 'Stopped'; FailStart = $false; Race = $false }
        $service | Add-Member ScriptMethod Start {
            $script:events.Add("start:$($this.Name)")
            if ($this.Race) { $this.Status = 'Running'; throw 'Automatic start race' }
            if ($this.FailStart) { throw 'Service logon failed' }
            $this.Status = 'StartPending'
        }
        $service | Add-Member ScriptMethod WaitForStatus { param($status, $timeout) $this.Status = [string]$status }
        $service | Add-Member ScriptMethod Refresh {}
        $script:services[$name] = $service
    }
    $script:services['hasarbotu-api'] | Add-Member NoteProperty ServicesDependedOn @($script:services['postgresql-x64-17'])
}
# These overrides keep all service and network operations inside the fixture.
function Get-Service { param([string[]]$Name, $ErrorAction) foreach ($item in $Name) { $script:services[$item] } }
function Invoke-RestMethod {
    param($Uri, $TimeoutSec, $ErrorAction, $Headers)
    $script:events.Add("http:$Uri")
    if ($Uri -like 'https:*') {
        if ($script:services['hasarbotu-field-portal'].Status -ne 'Running') { throw 'HTTPS requires the field portal' }
        if ($script:stopApiOnHttps) { $script:services['hasarbotu-api'].Status = 'Stopped' }
    }
    $response = $script:responses.Dequeue()
    if ($response -is [Exception]) { throw $response }
    return $response
}
function Start-Sleep { param($Milliseconds) $script:events.Add('wait') }

Reset-Fixture
$result = Start-HasarBotuOfficeServer
Assert-True ($result.status -eq 'PASS' -and $result.services.Count -eq 6 -and $result.fieldPortalHealthy) 'all six core services and field portal readiness are verified'
Assert-True (($script:events -join '|') -eq 'start:postgresql-x64-17|start:hasarbotu-api|http:http://127.0.0.1:3100/health|start:hasarbotu-field-portal|start:hasarbotu-lan-https|start:hasarbotu-file-agent|start:hasarbotu-folder-discovery|http:https://desktop-efn2g33.tail276cda.ts.net/health|http:https://desktop-efn2g33.tail276cda.ts.net/field-health') 'API readiness precedes workers and Tailscale is not a startup dependency'
$script:events.Clear()
$script:responses.Enqueue(@{ status = 'ok' }); $script:responses.Enqueue(@{ status = 'ok' })
$script:responses.Enqueue(@{ status = 'ok' })
[void](Start-HasarBotuOfficeServer)
Assert-True (@($script:events | Where-Object { $_ -like 'start:*' }).Count -eq 0) 'already-running services are not started again'

Reset-Fixture
$pg19 = $script:services['postgresql-x64-17'].PSObject.Copy()
$pg19.Name = 'postgresql-x64-19'
$script:services[$pg19.Name] = $pg19
$script:services['hasarbotu-api'].ServicesDependedOn = @($pg19)
[void](Start-HasarBotuOfficeServer)
Assert-True ($script:events[0] -eq 'start:postgresql-x64-19' -and $script:events -notcontains 'start:postgresql-x64-17') 'launcher starts the PostgreSQL 19 SCM dependency after cutover'

foreach ($dependencyNames in @(@{ names = @() }, @{ names = @('postgresql-x64-17', 'postgresql-x64-19') }, @{ names = @('postgresql-x64-18') })) {
    Reset-Fixture
    $script:services['hasarbotu-api'].ServicesDependedOn = @($dependencyNames.names | ForEach-Object { [pscustomobject]@{ Name = $_ } })
    $rejected = $false
    try { [void](Start-HasarBotuOfficeServer) }
    catch { $rejected = $_.Exception.Message -match 'PostgreSQL' }
    Assert-True ($rejected -and $script:events.Count -eq 0) 'invalid PostgreSQL dependencies are rejected before service operations'
}

Reset-Fixture
$script:services['hasarbotu-api'].Race = $true
Assert-True ((Start-HasarBotuOfficeServer).status -eq 'PASS') 'an observed automatic-start race succeeds'

Reset-Fixture
$script:services.Remove('Tailscale')
Assert-True ((Start-HasarBotuOfficeServer).status -eq 'PASS') 'Tailscale need not be installed to start core services'

Reset-Fixture
$script:services['hasarbotu-office-gateway'] = $script:services['hasarbotu-api'].PSObject.Copy()
$script:services['hasarbotu-office-gateway'].Name = 'hasarbotu-office-gateway'
$script:services['hasarbotu-network-discovery'] = $script:services['hasarbotu-api'].PSObject.Copy()
$script:services['hasarbotu-network-discovery'].Name = 'hasarbotu-network-discovery'
$script:services.Remove('Tailscale')
function Confirm-HasarBotuOfficeGateway {
    param($ProfileFile)
    Assert-True ($script:services['hasarbotu-office-gateway'].Status -eq 'Running' -and $script:services['hasarbotu-network-discovery'].Status -eq 'Running') 'v2 gateway verification follows both service starts'
    $script:events.Add('gateway:verified')
}
$profileFixture = [IO.Path]::GetTempFileName()
try {
    $result = Start-HasarBotuOfficeServer -NetworkProfile $profileFixture
    Assert-True ($result.status -eq 'PASS' -and $result.services.Count -eq 8) 'v2 starts and verifies all core services without Tailscale'
    Assert-True (@($script:events | Where-Object { $_ -like 'http:https:*tail*' }).Count -eq 0) 'v2 health never depends on Tailscale DNS or Serve'
    Assert-True ($script:events.IndexOf('start:hasarbotu-office-gateway') -lt $script:events.IndexOf('start:hasarbotu-lan-https')) 'independent LAN listener starts before legacy compatibility services'

    Reset-Fixture
    foreach ($name in @('hasarbotu-office-gateway', 'hasarbotu-network-discovery', 'hasarbotu-office-remote')) {
        $script:services[$name] = $script:services['hasarbotu-api'].PSObject.Copy()
        $script:services[$name].Name = $name
    }
    $script:services.Remove('Tailscale')
    $result = Start-HasarBotuOfficeServer -NetworkProfile $profileFixture
    Assert-True ($result.status -eq 'PASS' -and $result.services.Count -eq 9) 'an installed remote tunnel is started and included in the final service check'
    Assert-True ($script:events.IndexOf('http:http://127.0.0.1:3100/health') -lt $script:events.IndexOf('start:hasarbotu-office-remote')) 'remote access starts only after the API is healthy'
    Assert-True (@($script:events | Where-Object { $_ -like 'http:https:*tail*' }).Count -eq 0) 'remote access does not introduce a Tailscale health dependency'
} finally { Remove-Item -LiteralPath $profileFixture }

Reset-Fixture
$script:services['hasarbotu-api'].FailStart = $true
$failed = $false
try { [void](Start-HasarBotuOfficeServer) } catch { $failed = $_.Exception.Message -match 'Service logon failed' }
Assert-True $failed 'a real service start error is preserved'
Assert-True (-not $script:events.Contains('start:hasarbotu-file-agent')) 'workers stay untouched after an API startup failure'

Reset-Fixture
$script:services['hasarbotu-field-portal'].FailStart = $true
$failed = $false
try { [void](Start-HasarBotuOfficeServer) } catch { $failed = $_.Exception.Message -match 'Service logon failed' }
Assert-True $failed 'a failed portal startup prevents a false success'
Assert-True (@($script:events | Where-Object { $_ -like 'http:https:*' }).Count -eq 0) 'HTTPS readiness is not checked before the portal starts'

Reset-Fixture
$script:stopApiOnHttps = $true
$failed = $false
try { [void](Start-HasarBotuOfficeServer) } catch { $failed = $_.Exception.Message -match 'hasarbotu-api' }
Assert-True $failed 'an orphan HTTP listener cannot hide a stopped API service'

Reset-Fixture
$script:responses.Clear()
$script:responses.Enqueue([InvalidOperationException]::new('Connection refused'))
$script:responses.Enqueue(@{ status = 'degraded' })
$script:responses.Enqueue(@{ status = 'ok' })
Wait-HasarBotuHttpReady -Uri 'http://fixture/health'
Assert-True (@($script:events | Where-Object { $_ -like 'http:*' }).Count -eq 3) 'startup waits for an actual healthy HTTP response'
$script:responses.Enqueue(@{ status = 'degraded' })
$failed = $false
try { Wait-HasarBotuHttpReady -Uri 'http://fixture/health' -TimeoutSeconds 0 } catch { $failed = $_.Exception -is [TimeoutException] }
Assert-True $failed 'degraded health fails within the bounded timeout'

Reset-Fixture
$script:services['hasarbotu-api'].Status = 'StartPending'
[void](Start-HasarBotuOfficeServer)
Assert-True (-not $script:events.Contains('start:hasarbotu-api')) 'a pending service is awaited without a duplicate start'

$commandLine = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'start-office-server.cmd') | Where-Object { $_ -match ' -Command ' }
$command = [regex]::Match($commandLine, ' -Command "(.*)"$')
Assert-True $command.Success 'the desktop command contains a valid PowerShell launch expression'
$script:launch = $null
function Start-Process {
    param($FilePath, $ArgumentList, $Verb, $WindowStyle, $ErrorAction)
    $script:launch = [pscustomobject]$PSBoundParameters
}
& ([scriptblock]::Create($command.Groups[1].Value))
Assert-True ($script:launch.Verb -eq 'RunAs' -and $script:launch.WindowStyle -eq 'Normal') 'desktop activation requests administrator elevation and a visible result window'
Assert-True ($script:launch.ArgumentList -eq '-NoProfile -ExecutionPolicy Bypass -File C:\ProgramData\HasarBotu\office-management\server-start\start-office-server.ps1') 'the elevated process runs the exact installed protected script'
Write-Output "$script:checks/$script:checks PASS"
