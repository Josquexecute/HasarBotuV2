$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
$utf8 = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = $utf8
[Console]::InputEncoding = $utf8
$inputData = [Console]::In.ReadToEnd() | ConvertFrom-Json
$photo = 'HasarBotu-Field-Photo-Worker'
$daily = 'HasarBotu-Office-Daily-Backup'
$cloudTasks = @('HasarBotu-Office-Source-Attestations','HasarBotu-Office-Pending-Source-Attestations','HasarBotu-ValueLoss-OutputAttestations','HasarBotu-Office-Source-Batch-20261011')
$services = @(Get-CimInstance Win32_Service -Filter "Name LIKE 'hasarbotu-%' OR Name='postgresql-x64-19'")
function Get-ControlWrapper([string]$name) {
  $service = $services | Where-Object Name -eq "hasarbotu-$name"
  $file = [IO.Path]::ChangeExtension($service.PathName.Trim('"'), 'xml')
  $data = ([xml][IO.File]::ReadAllText($file)).service
  $settings = @{}
  foreach ($entry in $data.env) {
    if ($entry.name -in 'HASARBOTU_AGENT_ROOTS','HASARBOTU_AGENT_FRESHNESS_GATE_TOOL_PATH','HASARBOTU_AGENT_PCLOUD_DB_PATH','HASARBOTU_VALUE_LOSS_ARCHIVE_BINDINGS','HASARBOTU_VALUE_LOSS_OUTPUT_BINDING','HASARBOTU_TRACKING_ENABLED','PORT') {
      $settings[$entry.name] = $entry.value
    }
  }
  @{file=$file; dir=(Split-Path $file); runtime=$data.workingdirectory; node=$data.executable; account=$service.StartName; settings=$settings}
}
$scanner = Get-ControlWrapper 'folder-discovery'
$agent = Get-ControlWrapper 'file-agent'
$api = Get-ControlWrapper 'api'
$photoTask = Get-ScheduledTask -TaskName $photo -TaskPath '\'
$photoRoot = Split-Path ($photoTask.Actions.Arguments -split '"')[1]
function Get-ControlSetting($key) { [Environment]::GetEnvironmentVariable($key, 'Machine') }
function Get-ControlStatus {
  $backup = Get-ScheduledTaskInfo -TaskName $daily -TaskPath '\'
  $disks = @(Get-CimInstance Win32_LogicalDisk | Where-Object DriveType -eq 3 | ForEach-Object {
    @{drive=$_.DeviceID; fs=$_.FileSystem; free=[Math]::Round($_.FreeSpace/1GB,1); size=[Math]::Round($_.Size/1GB,1)}
  })
  @{hostName=$env:COMPUTERNAME; api=$api; agent=$agent; scanner=$scanner; worker=$photoRoot;
    services=@($services | Select-Object Name,State,StartMode); disks=$disks
    photo=$photoTask.State.ToString(); backup=@{last=$backup.LastRunTime.ToUniversalTime().ToString('o'); result=$backup.LastTaskResult; next=$backup.NextRunTime.ToUniversalTime().ToString('o')}
    machine=Get-ControlSetting 'HASARBOTU_AGENT_ROOTS'; database=Get-ControlSetting 'HASARBOTU_AGENT_PCLOUD_DB_PATH'
    cloudTasks=@(Get-ScheduledTask -TaskName $cloudTasks -TaskPath '\' | Where-Object { $_.Settings.Enabled } | ForEach-Object TaskName)
  }
}
function Set-ControlService([string]$name,[string]$action) {
  if ($name -notin $services.Name -or $name -notlike 'hasarbotu-*') { throw 'service' }
  $service = Get-Service -Name $name
  if ($action -in 'stop','restart' -and $service.Status -ne 'Stopped') {
    Stop-Service -Name $name -ErrorAction Stop
    $service.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(60))
  }
  if ($action -in 'start','restart') {
    Start-Service -Name $name
    $service.WaitForStatus('Running', [TimeSpan]::FromSeconds(60))
  }
}
function Set-ControlPhoto([bool]$enable) {
  if ($enable) {
    Enable-ScheduledTask -InputObject $photoTask | Out-Null
    if (!$inputData.start) {return}
    Start-ScheduledTask -InputObject $photoTask
  } else {
    Disable-ScheduledTask -InputObject $photoTask | Out-Null
    Stop-ScheduledTask -InputObject $photoTask
  }
  $until = (Get-Date).AddSeconds(25)
  do {
    Start-Sleep -Milliseconds 500
    $workers = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
      $_.CommandLine -and $_.CommandLine.Replace('/','\').Contains((Join-Path $photoRoot 'field-photo-runner.mjs'))
    })
    if (($enable -and $workers.Count -eq 1) -or (!$enable -and !$workers.Count)) {return}
  } while ((Get-Date) -lt $until)
  throw 'worker'
}
function Get-ControlVolume([string]$root) {
  if ($root -notmatch '^[A-Za-z]:\\[^\\]') {throw 'drive'}
  $volume = Get-Volume -DriveLetter $root[0]
  if ($volume.DriveType -ne 'Fixed' -or $volume.FileSystem -ne 'NTFS') { throw 'drive' }
  $user = $agent.account.Replace('.\',"$env:COMPUTERNAME\")
  $rights = (Get-Acl -LiteralPath $root).Access | Where-Object {
    $_.IdentityReference.Value -eq $user -and $_.AccessControlType -eq 'Allow' -and
    ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::Modify) -eq [Security.AccessControl.FileSystemRights]::Modify -and
    ($_.InheritanceFlags -band 3) -eq 3
  }
  if (!$rights) {throw 'permissions'}
  $volume.Path + $root.Substring(3)
}
function Set-ControlXml($path,$values) {
  $document = New-Object System.Xml.XmlDocument
  $document.PreserveWhitespace = $true
  $document.Load($path)
  foreach ($pair in $values.psobject.Properties) {
    $item = $document.service.env | Where-Object name -eq $pair.Name
    if (!$item) {
      $item = $document.CreateElement('env')
      $item.SetAttribute('name',$pair.Name)
      $document.service.AppendChild($item) | Out-Null
    }
    $item.SetAttribute('value',[string]$pair.Value)
  }
  $document.Save($path)
}
switch ($inputData.op) {
  { $_ -in @('resolveVersions','restoreEmpty') } {
    $empty = $inputData.op -eq 'restoreEmpty'
    $sid = ([Security.Principal.NTAccount]::new($agent.account.Replace('.\',"$env:COMPUTERNAME\"))).Translate([Security.Principal.SecurityIdentifier])
    foreach ($c in $inputData.copies) {
      $acl = Get-Acl -LiteralPath $c.server
      $access = $acl.GetSecurityDescriptorSddlForm('Access')
      if (!$access.Contains($sid.Value) -or (!$empty -and ($access -ne (Get-Acl -LiteralPath $c.mirror).GetSecurityDescriptorSddlForm('Access') -or
          (Get-FileHash -LiteralPath $c.mirror).Hash -ne $c.expected)) -or (Get-FileHash -LiteralPath $c.server).Hash -ne $c.expected -or
          (Get-FileHash -LiteralPath $c.staged).Hash -ne $c.desired -or (Get-FileHash -LiteralPath $c.cloud).Hash -ne $c.desired -or
          (Test-Path -LiteralPath $c.previous)) { throw 'version_changed' }
      $guard = $null
      try {
        if ($empty) {
          $guard = [IO.File]::Open($c.server,'Open','Read',([IO.FileShare]::Read -bor [IO.FileShare]::Delete))
          if ($guard.Length -ne 0 -or $c.desired -eq $c.expected -or $c.server -notmatch '\.(jpe?g|png)$' -or
              ((Get-Item -LiteralPath $c.server -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'empty_copy_changed' }
        }
        [IO.File]::Replace($c.staged,$c.server,$c.previous)
      } finally { if ($guard) { $guard.Dispose() } }
      Set-Acl -LiteralPath $c.server -AclObject $acl
      if ((Get-Acl -LiteralPath $c.server).GetSecurityDescriptorSddlForm('Access') -ne $access -or
          (Get-FileHash -LiteralPath $c.previous).Hash -ne $c.expected -or
          (Get-FileHash -LiteralPath $c.server).Hash -ne $c.desired) { throw 'version_changed' }
    }
  }
  'status' { Get-ControlStatus | ConvertTo-Json -Compress -Depth 6 }
  'service' { Set-ControlService $inputData.name $inputData.action }
  'photo' { Set-ControlPhoto $inputData.enable }
  'volumes' { @{main=Get-ControlVolume $inputData.main; output=Get-ControlVolume $inputData.output} | ConvertTo-Json -Compress }
  'xml' { Set-ControlXml $inputData.path $inputData.values }
  'replace' { [IO.File]::Replace($inputData.temp,$inputData.path,($inputData.temp+'.previous')); [IO.File]::Delete($inputData.temp+'.previous') }
  'roots' { [Environment]::SetEnvironmentVariable('HASARBOTU_AGENT_ROOTS',$inputData.value,'Machine') }
  'cloud' {
    foreach ($task in $inputData.tasks) {
      if ($task -notin $cloudTasks) {throw 'task'}
      if ($inputData.enable) {Enable-ScheduledTask -TaskName $task -TaskPath '\' | Out-Null}
      else {
        Disable-ScheduledTask -TaskName $task -TaskPath '\' | Out-Null
        Stop-ScheduledTask -TaskName $task -TaskPath '\'
      }
    }
  }
  'sourceCheck' {
    $task = Get-ScheduledTask -TaskName 'HasarBotu-Office-Source-Attestations' -TaskPath '\'
    $launcher = Join-Path $env:ProgramData 'HasarBotu\office-management\source-refresh\run-office-source-refresh.exe'
    if ($task.State -ne 'Ready' -or $task.Actions.Count -ne 1 -or $task.Actions[0].Execute -ne $launcher -or $task.Actions[0].Arguments -ne 'all') {throw 'sourceCheck'}
    Start-ScheduledTask -InputObject $task
  }
  'backup' {
    if ((Get-ScheduledTask -TaskName $daily -TaskPath '\').State -ne 'Ready') {throw 'backup'}
    Start-ScheduledTask -TaskName $daily -TaskPath '\'
  }
  default { throw 'unsupported' }
}
