@echo off
REM =====================================================================
REM HiveHack Windows one-click sidecar build script
REM
REM   NOTE: Since 2026-05, this step is also performed automatically by
REM   `build-desktop.bat dist` (see step 3). This script is kept for CI
REM   pipelines and developers who only want the standalone sidecar exe
REM   without packaging Electron.
REM
REM   Output:
REM     dist-exe\hivehack.exe           Single Windows x64 binary
REM     dist-exe\web\                   Static web UI (copied next to exe)
REM
REM   Requirements:
REM     - Bun 1.3.9+  (https://bun.sh)
REM     - Node toolchain is NOT required
REM
REM   Usage:
REM     build-exe.bat                   Full build (install + web + exe)
REM     build-exe.bat --skip-install    Skip `bun install` step
REM     build-exe.bat --no-web          Skip web UI build (binary only)
REM =====================================================================

setlocal EnableDelayedExpansion

set "ROOT=%~dp0"
set "ROOT=%ROOT:~0,-1%"

set "SKIP_INSTALL=0"
set "SKIP_WEB=0"

:parse_args
if "%~1"=="" goto after_args
if /i "%~1"=="--skip-install" set "SKIP_INSTALL=1"
if /i "%~1"=="--no-web"       set "SKIP_WEB=1"
shift
goto parse_args
:after_args

REM --- 0. Check bun ---------------------------------------------------
where bun >nul 2>&1
if errorlevel 1 (
  echo [ERROR] bun not found in PATH. Install from https://bun.sh then retry.
  exit /b 1
)

REM Skip husky prepare script (there may be no .git here, harmless but noisy).
set "HUSKY=0"

pushd "%ROOT%" >nul

echo ============================================================
echo  HiveHack build ^| root = %ROOT%
echo ============================================================

REM --- 1. bun install -------------------------------------------------
REM NOTE: on Windows with deep/Unicode paths, a few transitive deps
REM (e.g. @jimp/*) may fail with ENOENT copyfile. They are image-plugin
REM dead weight and not referenced by our code, so we only warn and keep
REM going. If the real build needs a missing dep it will surface later.
if "%SKIP_INSTALL%"=="1" (
  echo [1/4] Skipping `bun install` ^(--skip-install^)
) else (
  echo [1/4] bun install
  call bun install
  if errorlevel 1 (
    echo [WARN] bun install returned non-zero. Continuing anyway; if the
    echo        failing packages were not critical the build will still succeed.
    echo        If the build fails below, see the "path too long / Unicode" tip
    echo        printed at the end of this script.
  )
)

REM --- 2. Build web UI (packages/app) --------------------------------
if "%SKIP_WEB%"=="1" (
  echo [2/4] Skipping web UI build ^(--no-web^)
) else (
  echo [2/4] Building web UI  =^> packages\app\dist
  pushd "%ROOT%\packages\app" >nul
  call bun run build
  if errorlevel 1 (
    popd >nul
    goto fail
  )
  popd >nul
)

REM --- 3. Build Windows exe via Bun's single-file compiler -----------
echo [3/4] Compiling hivehack.exe  ^(bun --compile, target=bun-windows-x64^)
pushd "%ROOT%\packages\hivehack" >nul
call bun script\build-web.ts --target=bun-windows-x64
if errorlevel 1 (
  popd >nul
  goto fail
)
popd >nul

REM --- 4. Assemble dist-exe\ -----------------------------------------
echo [4/4] Assembling dist-exe\
set "OUT=%ROOT%\dist-exe"
if exist "%OUT%" rmdir /s /q "%OUT%"
mkdir "%OUT%"

REM Locate the freshly built binary (naming: hivehack-windows-x64).
set "EXE_SRC=%ROOT%\packages\hivehack\dist\hivehack-windows-x64\bin\hivehack.exe"
if not exist "%EXE_SRC%" (
  echo [ERROR] Expected binary not found: %EXE_SRC%
  goto fail
)
copy /y "%EXE_SRC%" "%OUT%\hivehack.exe" >nul

if "%SKIP_WEB%"=="0" (
  xcopy /e /i /q /y "%ROOT%\packages\app\dist" "%OUT%\web" >nul
)

echo.
echo ============================================================
echo  SUCCESS
echo    Binary : %OUT%\hivehacknew.exe
if "%SKIP_WEB%"=="0" echo    Web UI : %OUT%\web\
echo.
echo  To run:
echo    dist-exe\hivehack.exe
echo    then open http://127.0.0.1:4096 in your browser.
echo.
echo  The server auto-discovers the web UI from `web\` next to the exe.
echo  Env vars: HIVEHACK_HOST (default 127.0.0.1), HIVEHACK_PORT (default 4096).
echo ============================================================
popd >nul
exit /b 0

:fail
echo.
echo [FAILED] See error above.
echo.
echo ---------------- Troubleshooting -----------------------------------
echo If you see "ENOENT copyfile" or "path too long" errors, Windows is
echo choking on the repo path:
echo   %ROOT%
echo because it is deeply nested, contains Unicode/Chinese folder names,
echo or a `+` character. Try one of:
echo.
echo   1) Move the repo to a short ASCII path, e.g.
echo         D:\hivehack\  or  C:\src\hivehack\
echo      then re-run this script from there. Fastest fix.
echo.
echo   2) Enable Windows long paths (admin PowerShell, requires reboot):
echo         reg add HKLM\SYSTEM\CurrentControlSet\Control\FileSystem ^
echo           /v LongPathsEnabled /t REG_DWORD /d 1 /f
echo.
echo   3) Delete node_modules and retry:
echo         rmdir /s /q node_modules
echo         build-exe.bat
echo --------------------------------------------------------------------
popd >nul
exit /b 1
