; "Apagar os dados do aplicativo", in the uninstaller, also forgets this PC's pairing, which Windows keeps apart.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    nsExec::Exec '"$SYSDIR\cmdkey.exe" "/delete:VOID Link/https://void-ai-roan.vercel.app"'
    Pop $0
  ${EndIf}
!macroend
