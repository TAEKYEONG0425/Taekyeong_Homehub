@echo off
chcp 65001 >nul
setlocal
rem ============================================================================
rem  HaemilViewer.exe 빌드 — Windows 에 들어 있는 .NET Framework csc.exe 만 씁니다.
rem  (Visual Studio·NuGet·인터넷 설치 필요 없음. 프런트 PC 에서 그대로 실행해도 됩니다.)
rem
rem  쓰는 법: 이 파일을 더블클릭 → 같은 폴더에 HaemilViewer.exe 가 생깁니다.
rem  필요한 파일: HaemilViewer.cs , app.manifest , (이 파일)
rem ============================================================================
cd /d "%~dp0"

set "FW=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319"
if not exist "%FW%\csc.exe" set "FW=%WINDIR%\Microsoft.NET\Framework\v4.0.30319"
if not exist "%FW%\csc.exe" goto nocsc

if not exist "HaemilViewer.cs" goto nosrc
if not exist "app.manifest" goto nosrc

echo csc.exe: %FW%\csc.exe
"%FW%\csc.exe" /nologo /target:winexe /platform:anycpu /optimize+ /langversion:5 ^
  /out:HaemilViewer.exe /win32manifest:app.manifest ^
  /r:"%FW%\System.dll" /r:"%FW%\System.Core.dll" ^
  /r:"%FW%\System.Drawing.dll" /r:"%FW%\System.Windows.Forms.dll" ^
  HaemilViewer.cs
if errorlevel 1 goto fail

echo.
echo [완료] HaemilViewer.exe 를 만들었습니다.
echo        %~dp0HaemilViewer.exe
echo.
echo 다음: HaemilViewer.exe 를 더블클릭(관리자 권한 허용) → [설정 (서버·토큰)] 에 토큰 입력
pause
exit /b 0

:nocsc
echo [실패] csc.exe(.NET Framework 4.x)를 찾지 못했습니다.
echo        Windows 기능에서 .NET Framework 4.x 를 켜 주세요.
pause
exit /b 1

:nosrc
echo [실패] HaemilViewer.cs · app.manifest 가 이 폴더에 있어야 합니다.
pause
exit /b 1

:fail
echo.
echo [실패] 빌드 오류가 났습니다. 위 메시지를 확인해 주세요.
pause
exit /b 1
