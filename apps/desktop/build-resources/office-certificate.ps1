$officeThumbprint = '7DFD74E020F8AAAA36FDF0C7F65115029C837793'

function Read-OfficeCertificate([byte[]]$Bytes, [datetime]$Now = [datetime]::UtcNow) {
  $algorithm = [Security.Cryptography.SHA256]::Create()
  try { $digest = [BitConverter]::ToString($algorithm.ComputeHash($Bytes)).Replace('-', '') }
  finally { $algorithm.Dispose() }
  if ($digest -cne 'DFDB74D49F485CF4EDF346282E0CC7CA43FEDA7FB37780558B4526F405A42838') {
    throw 'CERTIFICATE_SHA256_MISMATCH'
  }
  $cert = [Security.Cryptography.X509Certificates.X509Certificate2]::new($Bytes)
  if ($cert.HasPrivateKey -or $cert.Thumbprint -cne $officeThumbprint -or $cert.Subject -cne $cert.Issuer) {
    throw 'UNEXPECTED_CERTIFICATE_IDENTITY'
  }
  $eku = @($cert.Extensions['2.5.29.37'].EnhancedKeyUsages | ForEach-Object Value)
  $usage = $cert.Extensions['2.5.29.15'].KeyUsages
  if ($eku.Count -ne 1 -or $eku[0] -cne '1.3.6.1.5.5.7.3.3' -or $usage -ne 'DigitalSignature') {
    throw 'UNEXPECTED_CERTIFICATE_USAGE'
  }
  if ($Now.ToUniversalTime() -lt $cert.NotBefore.ToUniversalTime() -or $Now.ToUniversalTime() -gt $cert.NotAfter.ToUniversalTime()) {
    throw 'CERTIFICATE_OUTSIDE_VALIDITY_PERIOD'
  }
  return $cert
}

function Test-OfficeRoot([Security.Cryptography.X509Certificates.X509Certificate2]$Certificate) {
  foreach ($location in 'CurrentUser', 'LocalMachine') {
    if (Test-Path -LiteralPath "Cert:/$location/Disallowed/$officeThumbprint") {
      throw 'CERTIFICATE_EXPLICITLY_DISTRUSTED'
    }
  }
  $existing = Get-Item -LiteralPath "Cert:/LocalMachine/Root/$officeThumbprint" -ErrorAction SilentlyContinue
  if ($null -eq $existing) { return $false }
  if ([Convert]::ToBase64String($existing.RawData) -cne [Convert]::ToBase64String($Certificate.RawData)) {
    throw 'UNEXPECTED_ROOT_CERTIFICATE'
  }
  return $true
}

function Add-OfficeRoot([byte[]]$Bytes) {
  $cert = Read-OfficeCertificate $Bytes
  if (Test-OfficeRoot $cert) { return }
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = [Security.Principal.WindowsPrincipal]::new($identity)
  if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'ADMINISTRATOR_APPROVAL_REQUIRED'
  }
  $store = [Security.Cryptography.X509Certificates.X509Store]::new('Root', 'LocalMachine')
  try {
    $store.Open('ReadWrite')
    $store.Add($cert)
  } finally { $store.Dispose() }
  if (!(Test-OfficeRoot $cert)) { throw 'ROOT_CERTIFICATE_NOT_INSTALLED' }
}

function Invoke-OfficeTrust([string]$Source, [string]$Mode) {
  $bytes = [IO.File]::ReadAllBytes([IO.Path]::Combine($env:HB_NSIS_TRUST_DIR, 'HasarBotu-Office-Code-Signing.cer'))
  $cert = Read-OfficeCertificate $bytes
  if (Test-OfficeRoot $cert) { return 0 }
  if ($Mode -ceq 'check') { return 10 }
  if ($Mode -cne 'install') { throw 'UNEXPECTED_TRUST_MODE' }

  # Only validated bytes and the verified in-memory script cross the UAC boundary.
  $command = $Source + "`n" + '$ErrorActionPreference="Stop"; try { Add-OfficeRoot ([Convert]::FromBase64String("' +
    [Convert]::ToBase64String($bytes) + '")); exit 0 } catch { exit 1 }'
  $start = [Diagnostics.ProcessStartInfo]::new()
  $start.FileName = [IO.Path]::Combine($PSHOME, 'powershell.exe')
  $start.WorkingDirectory = [Environment]::SystemDirectory
  $start.Arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ' +
    [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
  $start.UseShellExecute = $true
  $start.Verb = 'runas'
  $process = [Diagnostics.Process]::Start($start)
  try {
    $process.WaitForExit()
    if ($process.ExitCode -ne 0 -or !(Test-OfficeRoot $cert)) { throw 'CERTIFICATE_TRUST_INSTALLATION_FAILED' }
  } finally { $process.Dispose() }
  return 0
}
