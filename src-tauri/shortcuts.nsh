; Keep Tauri's product and AppUserModelID. Rename verified links in place
; to preserve arguments, icon, working directory and shell metadata.
!define MUI_STARTMENUPAGE_REGISTRY_ROOT HKCU
!define MUI_STARTMENUPAGE_REGISTRY_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Personal Design Studio"
!define MUI_STARTMENUPAGE_REGISTRY_VALUENAME "StartMenuFolder"

Var VeloraTarget
Var VeloraMenu

!macro VeloraRename folder
  !insertmacro IsShortcutTarget "${folder}\Personal Design Studio.lnk" "$VeloraTarget"
  Pop $0
  ${If} $0 = 1
    ${If} ${FileExists} "${folder}\Velora.lnk"
      !insertmacro IsShortcutTarget "${folder}\Velora.lnk" "$VeloraTarget"
      Pop $0
      ${If} $0 = 1
        Delete "${folder}\Personal Design Studio.lnk"
      ${EndIf}
    ${Else}
      ; Rename refuses to replace an existing destination.
      Rename "${folder}\Personal Design Studio.lnk" "${folder}\Velora.lnk"
    ${EndIf}
  ${EndIf}
!macroend

; The interactive finish page creates the desktop link after POSTINSTALL.
Function .onGUIEnd
  ${If} $VeloraTarget != ""
    !insertmacro VeloraRename "$DESKTOP"
  ${EndIf}
FunctionEnd

!macro VeloraGuard folder
  ${If} ${FileExists} "${folder}\Personal Design Studio.lnk"
    !insertmacro IsShortcutTarget "${folder}\Personal Design Studio.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 != 1
      ; Prevent stock shortcut creation from overwriting a foreign link.
      StrCpy $NoShortcutMode 1
      StrCpy $WixMode 0
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  ${If} $AppStartMenuFolder == ""
    !insertmacro MUI_STARTMENU_GETFOLDER Application $AppStartMenuFolder
  ${EndIf}
  !insertmacro VeloraGuard "$SMPROGRAMS\$AppStartMenuFolder"
  !insertmacro VeloraGuard "$DESKTOP"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  StrCpy $VeloraTarget "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro VeloraRename "$SMPROGRAMS\$AppStartMenuFolder"
  !insertmacro VeloraRename "$DESKTOP"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Tauri clears the uninstall registry key before POSTUNINSTALL.
  !insertmacro MUI_STARTMENU_GETFOLDER Application $VeloraMenu
!macroend

!macro VeloraRemove folder
  !insertmacro IsShortcutTarget "${folder}\Velora.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $0
  ${If} $0 = 1
    !insertmacro UnpinShortcut "${folder}\Velora.lnk"
    Delete "${folder}\Velora.lnk"
    !if "${folder}" == "$SMPROGRAMS\$VeloraMenu"
      RMDir "${folder}"
    !endif
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    !insertmacro VeloraRemove "$DESKTOP"
    !insertmacro VeloraRemove "$SMPROGRAMS\$VeloraMenu"
  ${EndIf}
!macroend
