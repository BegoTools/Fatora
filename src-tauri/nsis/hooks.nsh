!macro NSIS_HOOK_POSTINSTALL
  ; Migrate legacy "Fatora" desktop shortcut to "Fatora ERP" and refresh icon
  StrCpy $R9 0
  ${If} ${FileExists} "$DESKTOP\Fatora.lnk"
    !insertmacro UnpinShortcut "$DESKTOP\Fatora.lnk"
    Delete "$DESKTOP\Fatora.lnk"
    StrCpy $R9 1
  ${EndIf}
  ${If} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
    StrCpy $R9 1
  ${EndIf}
  ${If} $R9 = 1
    Delete "$DESKTOP\${PRODUCTNAME}.lnk"
    CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "" "$INSTDIR\${MAINBINARYNAME}.exe" 0
    !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
  ${EndIf}

  ; Migrate legacy "Fatora" Start Menu shortcut and ensure current shortcut icon is fresh
  ${If} ${FileExists} "$SMPROGRAMS\Fatora.lnk"
    !insertmacro UnpinShortcut "$SMPROGRAMS\Fatora.lnk"
    Delete "$SMPROGRAMS\Fatora.lnk"
  ${EndIf}
  ${If} $NoShortcutMode <> 1
    Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "" "$INSTDIR\${MAINBINARYNAME}.exe" 0
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  ${EndIf}

  ; Clean up legacy "Fatora" program directory and uninstall entry (user data in $LOCALAPPDATA\com.fatora.app is untouched)
  ${If} $INSTDIR != "$LOCALAPPDATA\Fatora"
    ${If} ${FileExists} "$LOCALAPPDATA\Fatora\fatora_erp.exe"
      Delete "$LOCALAPPDATA\Fatora\fatora_erp.exe"
      Delete "$LOCALAPPDATA\Fatora\uninstall.exe"
      RMDir "$LOCALAPPDATA\Fatora"
    ${EndIf}
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Fatora"
    DeleteRegKey HKCU "Software\Fatora ERP\Fatora"
    DeleteRegKey HKCU "Software\Fatora\Fatora"
  ${EndIf}

  ; Flush Windows Explorer shell icon cache so the new icon renders immediately on Desktop and Taskbar
  System::Call 'shell32.dll::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
