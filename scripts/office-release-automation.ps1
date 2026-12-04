#Requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$StateDirectory,
    [Parameter(Mandatory)][string]$NodeDirectory,
    [switch]$Publish
)

$ErrorActionPreference = 'Stop'
$stateRoot = (Resolve-Path -LiteralPath $StateDirectory).ProviderPath
$nodeRoot = (Resolve-Path -LiteralPath $NodeDirectory).ProviderPath
$node = Join-Path $nodeRoot 'node.exe'
if (!(Test-Path -LiteralPath (Join-Path $nodeRoot 'npm.cmd') -PathType Leaf)) { throw 'Configured npm is unavailable.' }
$finalizer = Join-Path $PSScriptRoot 'finalize-signed-release.mjs'
$repo = 'Josquexecute/HasarBotuV2'
$origin = "https://github.com/$repo.git"
$checkout = Join-Path $stateRoot 'source'
$statusPath = Join-Path $stateRoot 'status.json'
$env:Path = "$nodeRoot;$env:Path"
$env:GH_PROMPT_DISABLED = '1'
$env:GIT_TERMINAL_PROMPT = '0'

function Invoke-Checked([string]$Program, [string[]]$Arguments) {
    $result = & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program returned exit code $LASTEXITCODE" }
    $result
}

function Read-GitHub([string]$Endpoint) {
    (Invoke-Checked gh @('api', "repos/$repo/$Endpoint")) -join "`n" | ConvertFrom-Json
}

function Invoke-Logged([string]$Program, [string[]]$Arguments, [string]$Name) {
    $stdout = Join-Path $stateRoot "$tag-$Name.stdout.log"
    $stderr = Join-Path $stateRoot "$tag-$Name.stderr.log"
    $process = Start-Process -FilePath $Program -ArgumentList $Arguments -WorkingDirectory $checkout -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    if ($process.ExitCode -ne 0) { throw "$Name failed with exit code $($process.ExitCode). See its local logs." }
}

function Write-Status([string]$State, [string]$Commit, [string]$Version, [string]$Detail = '') {
    $status = [ordered]@{
        state = $State
        commit = $Commit
        version = $Version
        detail = $Detail
        checkedAt = [DateTimeOffset]::UtcNow.ToString('o')
    }
    $temporary = "$statusPath.$PID.tmp"
    [IO.File]::WriteAllText($temporary, ($status | ConvertTo-Json -Compress))
    if (Test-Path -LiteralPath $statusPath -PathType Leaf) { [IO.File]::Replace($temporary, $statusPath, "$statusPath.previous") }
    else { [IO.File]::Move($temporary, $statusPath) }
    $status | ConvertTo-Json -Compress
}

$ref = ''
$tag = ''
$mutex = [Threading.Mutex]::new($false, 'Global\HasarBotu.StableReleaseAutomation')
$ownsMutex = $false
try {
    try { $ownsMutex = $mutex.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $ownsMutex = $true }
    if (!$ownsMutex) { Write-Output 'Another release automation run is active.'; exit 2 }
    if ((Invoke-Checked $node @('--version')) -notmatch '^v26\.(?:1[4-9]|[2-9]\d|[1-9]\d{2,})\.') { throw 'Node.js 26.14+ is required.' }
    $previous = (Invoke-Checked $node @($finalizer, '--check-previous')) -join "`n" | ConvertFrom-Json
    $ref = (Read-GitHub 'git/ref/heads/main').object.sha
    if ($ref -cnotmatch '^[a-f0-9]{40}$') { throw 'Invalid upstream main commit.' }
    $manifest = Read-GitHub "contents/apps/desktop/package.json?ref=$ref"
    $version = ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($manifest.content)) | ConvertFrom-Json).version
    if ($version -cnotmatch '^\d+\.\d+\.\d+$') { throw 'Invalid desktop version.' }
    $tag = "v$version"
    if ($previous.tag -ceq $tag -and $previous.sha -ceq $ref) {
        Write-Status 'verified' $ref $tag ([string]$previous.verificationRun)
        exit 0
    }
    if ([version]$version -le [version]$previous.tag.Substring(1)) {
        Write-Status 'version_bump_required' $ref $tag
        exit 0
    }
    $ci = (Invoke-Checked gh @('run', 'list', '--repo', $repo, '--workflow', 'desktop-release.yml', '--branch', 'main',
        '--commit', $ref, '--limit', '1', '--json', 'databaseId,status,conclusion,url')) -join "`n" | ConvertFrom-Json
    if (!$ci -or $ci.status -ne 'completed') { Write-Status 'waiting_for_ci' $ref $tag $ci.url; exit 0 }
    if ($ci.conclusion -ne 'success') { Write-Status 'ci_failed' $ref $tag $ci.url; exit 0 }
    if (!$Publish) { Write-Status 'check_only_ready' $ref $tag $ci.url; exit 0 }

    if (!(Test-Path -LiteralPath (Join-Path $checkout '.git') -PathType Container)) {
        Invoke-Checked git @('clone', '--single-branch', '--branch', 'main', $origin, $checkout)
    }
    Push-Location -LiteralPath $checkout
    try {
        if ((Invoke-Checked git @('remote', 'get-url', 'origin')) -cne $origin -or (Invoke-Checked git @('status', '--porcelain'))) {
            throw 'The dedicated release checkout is dirty or points to another repository.'
        }
        Invoke-Checked git @('fetch', 'origin', 'main')
        Invoke-Checked git @('checkout', '--detach', $ref)
        if ((Read-GitHub 'git/ref/heads/main').object.sha -cne $ref) { Write-Status 'main_advanced' $ref $tag; exit 0 }

        foreach ($script in @('finalize-signed-release.mjs', 'verify-previous-release.mjs', 'release-signing-policy.mjs')) {
            $deployed = (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot $script) -Algorithm SHA256).Hash
            $candidate = (Get-FileHash -LiteralPath (Join-Path $checkout "scripts/$script") -Algorithm SHA256).Hash
            if ($deployed -cne $candidate) { throw 'The deployed publication policy differs from the tested main checkout.' }
        }
        $variables = (Read-GitHub 'actions/variables?per_page=100').variables
        foreach ($name in @('HASARBOTU_DISTRIBUTION_NETWORK', 'HASARBOTU_OFFICE_API_ORIGIN', 'HASARBOTU_OFFICE_CA_CERTIFICATE',
            'HASARBOTU_OFFICE_HTTPS_PORT', 'HASARBOTU_OFFICE_DISCOVERY_PORT', 'HASARBOTU_OFFICE_REMOTE_ORIGIN', 'HASARBOTU_OFFICE_LAN_HOSTNAME')) {
            $value = ($variables | Where-Object name -ceq $name | Select-Object -First 1).value
            [Environment]::SetEnvironmentVariable($name, $value, 'Process')
        }
        $env:RUNNER_TEMP = $stateRoot
        $env:GITHUB_ENV = Join-Path $stateRoot 'profile-env.txt'
        [IO.File]::WriteAllText($env:GITHUB_ENV, '')
        $env:HASARBOTU_DISTRIBUTION_PROFILE = Join-Path $stateRoot 'hasarbotu-office-connection.json'
        Write-Status 'building' $ref $tag $ci.url
        Invoke-Logged $env:ComSpec @('/d', '/c', 'npm ci --no-audit --no-fund') 'dependencies'
        Invoke-Logged $node @('scripts/write-ci-distribution-profile.mjs') 'profile'
        Write-Status 'signing' $ref $tag $ci.url
        Invoke-Logged $node @('scripts/finalize-signed-release.mjs') 'publication'
        Write-Status 'published_verification_pending' $ref $tag
    } finally { Pop-Location }
} catch {
    Write-Status 'failed' $ref $tag $_.Exception.Message
    exit 1
} finally {
    if ($ownsMutex) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
