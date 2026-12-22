; The widget lives on the desktop with no taskbar button, so it is nearly always
; open while installing a new version. The standard question ("è in esecuzione,
; clicca su OK per chiuderla") left the old version in place when dismissed:
; close it without asking. Its files are written atomically, nothing is lost.
!macro customCheckAppRunning
  ${if} ${isUpdated}
    Sleep 1500 ; started by the widget itself, which is already quitting
  ${endIf}
  nsExec::Exec `"$CmdPath" /C taskkill /F /IM "${APP_EXECUTABLE_FILENAME}" /FI "USERNAME eq %USERNAME%"`
  Pop $0
  Sleep 1000
!macroend
