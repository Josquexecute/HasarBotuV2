; Only the signed distribution config includes this hook.
!define HB_TRUST_DIR "${__FILEDIR__}"
!define HB_TRUST_SCRIPT_SHA256 "8B810CE2756727CECE2737D92190805C5EDFA104FED346EFEBD1B51B3F850F54"

!macro RunOfficeTrust Mode
  ; Read, verify and invoke the same script bytes from memory. Never elevate an
  ; executable or script extracted to a user-writable temporary location.
  nsExec::ExecToLog '$SYSDIR\WindowsPowerShell\v1.0\powershell.exe -NoProfile -NonInteractive -Command "try { $$ErrorActionPreference = $\'Stop$\'; $$s = [IO.File]::ReadAllText([IO.Path]::Combine($$env:HB_NSIS_TRUST_DIR, $\'office-certificate.ps1$\')).Replace([string][char]13 + [char]10, [string][char]10); $$h = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($$s))).Replace($\'-$\', $\'$\'); if ($$h -cne $\'${HB_TRUST_SCRIPT_SHA256}$\') { exit 1 }; . ([scriptblock]::Create($$s)); exit (Invoke-OfficeTrust $$s $\'${Mode}$\') } catch { exit 1 }"'
  Pop $0
!macroend

!macro customInit
  Push $0
  Push $OUTDIR
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  ClearErrors
  File /oname=office-certificate.ps1 "${HB_TRUST_DIR}\office-certificate.ps1"
  File /oname=HasarBotu-Office-Code-Signing.cer "${HB_TRUST_DIR}\HasarBotu-Office-Code-Signing.cer"
  IfErrors hb_trust_failed
  System::Call 'kernel32::SetEnvironmentVariableW(w "HB_NSIS_TRUST_DIR", w "$PLUGINSDIR") i .r0'
  StrCmp $0 0 hb_trust_failed
  !insertmacro RunOfficeTrust check
  StrCmp $0 0 hb_trust_done
  StrCmp $0 10 0 hb_trust_failed
  IfSilent hb_trust_failed
  MessageBox MB_YESNO|MB_DEFBUTTON2|MB_ICONEXCLAMATION "HasarBotu kod imzalama sertifikası Windows LocalMachine\Root deposuna eklenecek. Bu sertifikaya bilgisayardaki tüm kullanıcılar için makine genelinde güven verilir.$\r$\n$\r$\nYalnızca paketi yetkili kaynaktan aldıysanız ve SHA-256 özetini bağımsız olarak doğruladıysanız devam edin. Sertifikaya güvenmeyi onaylıyor musunuz?" IDYES hb_trust_approved
  Goto hb_trust_failed

  hb_trust_approved:
  !insertmacro RunOfficeTrust install
  StrCmp $0 0 hb_trust_done

  hb_trust_failed:
  IfSilent +2
  MessageBox MB_OK|MB_ICONSTOP "Sertifika doğrulanamadı veya güven kurulumu onaylanmadı ya da tamamlanamadı. HasarBotu kurulumu durduruldu."
  SetErrorLevel 1
  Quit

  hb_trust_done:
  System::Call 'kernel32::SetEnvironmentVariableW(w "HB_NSIS_TRUST_DIR", p 0)'
  Pop $0
  SetOutPath "$0"
  Pop $0
!macroend
