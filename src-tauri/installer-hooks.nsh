!macro NSIS_HOOK_PREINSTALL
  ClearErrors
  GetTempFileName $0 "$INSTDIR"
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONSTOP "安装程序无法写入此目录：$\r$\n$INSTDIR$\r$\n$\r$\n请关闭安装程序后重新启动，在 Windows 权限提示中确认，或选择有写入权限的安装目录。" /SD IDOK
    SetErrorLevel 5
    Abort
  ${EndIf}
  Delete "$0"

  ; Check the selected directory even when the previous copy has no registry entry.
  ; Tauri's Restart Manager checks running processes immediately after this hook.
  IfSilent fastsave_install_ready
  StrCmp $PassiveMode 1 fastsave_install_ready
  IfFileExists "$INSTDIR\${MAINBINARYNAME}.exe" 0 fastsave_install_ready
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "此目录已有 FastSave：$\r$\n$INSTDIR$\r$\n$\r$\n是否覆盖安装？下载记录和设置将保留。" IDYES fastsave_install_ready
  SetErrorLevel 1
  Abort
  fastsave_install_ready:
!macroend

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\fastsave" "" "URL:FastSave Grab"
  WriteRegStr HKCU "Software\Classes\fastsave" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\fastsave\shell\open\command" "" '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\"'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ReadRegStr $0 HKCU "Software\Classes\fastsave\shell\open\command" ""
  ${If} $0 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\"'
    DeleteRegKey HKCU "Software\Classes\fastsave"
  ${EndIf}
!macroend
