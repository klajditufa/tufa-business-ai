; Instaluesi i TUFA Business për Windows (për përdoruesin aktual, pa të drejta administratori).
; Të dhënat (%APPDATA%\TUFA Business) nuk fshihen nga çinstalimi.
Unicode true
!define APPNAME "TUFA Business"
!define APPKEY "TUFABusiness"
!ifndef VERSION
  !define VERSION "1.0.0"
!endif
Name "${APPNAME}"
OutFile "release\TUFA-Business-Setup-${VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\${APPNAME}"
InstallDirRegKey HKCU "Software\${APPKEY}" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 64
BrandingText "TUFA Consult"

!include "MUI2.nsh"
!define MUI_ICON "resources\icon.ico"
!define MUI_UNICON "resources\icon.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APPNAME}.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Hap TUFA Business"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Albanian"

VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=${LANG_ALBANIAN} "ProductName" "${APPNAME}"
VIAddVersionKey /LANG=${LANG_ALBANIAN} "CompanyName" "TUFA Consult"
VIAddVersionKey /LANG=${LANG_ALBANIAN} "FileDescription" "Instaluesi i ${APPNAME}"
VIAddVersionKey /LANG=${LANG_ALBANIAN} "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=${LANG_ALBANIAN} "LegalCopyright" "© TUFA Consult"

Section "TUFA Business" SecMain
  SectionIn RO
  ; Mbyll programin nëse është i hapur (përditësim)
  nsExec::Exec 'taskkill /F /T /IM "${APPNAME}.exe"'
  Sleep 800
  RMDir /r "$INSTDIR\resources"
  SetOutPath "$INSTDIR"
  File /r "release\win-unpacked\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateDirectory "$SMPROGRAMS\${APPNAME}"
  CreateShortCut "$SMPROGRAMS\${APPNAME}\${APPNAME}.lnk" "$INSTDIR\${APPNAME}.exe"
  CreateShortCut "$DESKTOP\${APPNAME}.lnk" "$INSTDIR\${APPNAME}.exe"
  WriteRegStr HKCU "Software\${APPKEY}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPKEY}" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPKEY}" "Publisher" "TUFA Consult"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPKEY}" "DisplayIcon" "$INSTDIR\${APPNAME}.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPKEY}" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPKEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  nsExec::Exec 'taskkill /F /T /IM "${APPNAME}.exe"'
  Sleep 800
  RMDir /r "$INSTDIR"
  Delete "$DESKTOP\${APPNAME}.lnk"
  RMDir /r "$SMPROGRAMS\${APPNAME}"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPKEY}"
  DeleteRegKey HKCU "Software\${APPKEY}"
SectionEnd
