@echo off
REM =====================================================================
REM HiveHack Electron desktop one-click build script
REM
REM   Output (depending on subcommand):
REM     packages\desktop\dist\main\*.cjs        bundled main + preload
REM     packages\desktop\resources\bin\         sidecar binary (copied)
REM     packages\desktop\resources\web\         optional bundled web UI
REM     packages\desktop\release\               installers (only for `dist`)
REM
REM   Requirements:
REM     - Bun 1.3.9+         (https://bun.sh)
REM     - Node.js 18+        (electron-builder requires it; Bun cannot replace it here)
REM     - dist-exe\hivehack.exe (run build-exe.bat first, or pass --skip-sidecar-check)
REM
REM   Usage:
REM     build-desktop.bat                       Full build (install + bundle + copy)
REM     build-desktop.bat dev                   Full build, then launch Electron dev
REM     build-desktop.bat dist                  Build installer for current platform
REM     build-desktop.bat clean                 Remove generated artifacts
REM     build-desktop.bat verify                Quick syntax/sanity check, no install
REM
REM   Flags (combinable, must come AFTER the subcommand):
REM     --skip-install         Do not run `bun install`
REM     --skip-web-build       Do not run `bun run --cwd packages/app build`
REM     --skip-sidecar-build   Do not invoke build-exe.bat to (re)build hivehack.exe
REM     --skip-sidecar-check   Do not require dist-exe\hivehack.exe to exist
REM =====================================================================

setlocal EnableDelayedExpansion EnableExtensions

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

set "DESKTOP=%ROOT%\packages\desktop"
set "DIST_EXE=%ROOT%\dist-exe"

REM ---------- Parse args ---------------------------------------------------
set "CMD=%~1"
if "%CMD%"=="" set "CMD=build"

set "SKIP_INSTALL=0"
set "SKIP_WEB_BUILD=0"
set "SKIP_SIDECAR_BUILD=1"
set "SKIP_SIDECAR_CHECK=0"

REM Drop subcommand (was %1) so remaining %1..%N are flags.
shift
:parse_flags
if "%~1"=="" goto after_flags
if /i "%~1"=="--skip-install"        (set "SKIP_INSTALL=1"        & shift & goto parse_flags)
if /i "%~1"=="--skip-web-build"      (set "SKIP_WEB_BUILD=1"      & shift & goto parse_flags)
if /i "%~1"=="--skip-sidecar-build"  (set "SKIP_SIDECAR_BUILD=1"  & shift & goto parse_flags)
if /i "%~1"=="--build-sidecar"       (set "SKIP_SIDECAR_BUILD=0"  & shift & goto parse_flags)
if /i "%~1"=="--skip-sidecar-check"  (set "SKIP_SIDECAR_CHECK=1"  & shift & goto parse_flags)
echo [WARN] Unknown flag: %~1
shift
goto parse_flags
:after_flags

set "HUSKY=0"
REM CRITICAL: A globally set ELECTRON_RUN_AS_NODE=1 forces every electron.exe
REM invocation into plain-Node mode, in which `require('electron')` is not
REM intercepted and the API object is unavailable. Clear it for this session.
set "ELECTRON_RUN_AS_NODE="

echo ============================================================
echo  HiveHack desktop ^| cmd=%CMD% ^| root=%ROOT%
echo ============================================================

REM ---------- Subcommand dispatch -----------------------------------------
if /i "%CMD%"=="clean"  goto :do_clean
if /i "%CMD%"=="verify" goto :do_verify
if /i "%CMD%"=="build"  goto :do_build
if /i "%CMD%"=="dev"    goto :do_build
if /i "%CMD%"=="dist"   goto :do_build
echo [ERROR] Unknown subcommand: %CMD%
echo Run `build-desktop.bat` with no args for usage.
exit /b 2

REM ========================================================================
:do_clean
REM ========================================================================
echo [clean] removing generated artifacts
if exist "%DESKTOP%\dist"           rmdir /s /q "%DESKTOP%\dist"
if exist "%DESKTOP%\release"        rmdir /s /q "%DESKTOP%\release"
if exist "%DESKTOP%\resources\bin"  rmdir /s /q "%DESKTOP%\resources\bin"
if exist "%DESKTOP%\resources\web"  rmdir /s /q "%DESKTOP%\resources\web"
echo [clean] done
exit /b 0

REM ========================================================================
:do_verify
REM ========================================================================
echo [verify] checking required files exist
call :check_file "%DESKTOP%\package.json"            || exit /b 1
call :check_file "%DESKTOP%\electron\main.ts"        || exit /b 1
call :check_file "%DESKTOP%\electron\preload.ts"     || exit /b 1
call :check_file "%DESKTOP%\electron\sidecar.ts"     || exit /b 1
call :check_file "%DESKTOP%\electron-builder.yml"    || exit /b 1
call :check_file "%DESKTOP%\scripts\build.mjs"       || exit /b 1
call :check_file "%DESKTOP%\scripts\copy-resources.mjs" || exit /b 1
echo [verify] all source files present
exit /b 0

REM ========================================================================
:do_build
REM ========================================================================

REM ---- Prerequisite checks ----------------------------------------------
where bun >nul 2>&1
if errorlevel 1 (
  echo [ERROR] bun not found in PATH. Install from https://bun.sh
  exit /b 1
)
where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] node not found in PATH. electron-builder needs Node.js.
  echo         Download Node 18+ LTS from https://nodejs.org
  exit /b 1
)

REM ---- (optional) Build sidecar -----------------------------------------
if "%SKIP_SIDECAR_BUILD%"=="0" (
  echo [1/5] Building sidecar via build-exe.bat
  pushd "%ROOT%" >nul
  call build-exe.bat
  if errorlevel 1 (
    popd >nul
    echo [ERROR] sidecar build failed
    exit /b 1
  )
  popd >nul
) else (
  echo [1/5] Skipping sidecar build ^(default; pass --build-sidecar to force^)
)

REM ---- Sidecar binary presence check ------------------------------------
if "%SKIP_SIDECAR_CHECK%"=="0" (
  if not exist "%DIST_EXE%\hivehack.exe" (
    echo [ERROR] sidecar binary not found at:
    echo         %DIST_EXE%\hivehack.exe
    echo         Run `build-exe.bat` first, or pass --skip-sidecar-check.
    exit /b 1
  )
)

REM ---- Install workspace deps -------------------------------------------
if "%SKIP_INSTALL%"=="1" (
  echo [2/5] Skipping `bun install` ^(--skip-install^)
) else (
  echo [2/5] Installing workspace deps via bun
  pushd "%ROOT%" >nul
  call bun install
  set "INSTALL_RC=!errorlevel!"
  popd >nul
  if not "!INSTALL_RC!"=="0" (
    echo [WARN] bun install returned !INSTALL_RC!. Continuing; if Electron is
    echo        missing the next step will fail with a clear error.
  )
)

REM ---- Build Web UI -------------------------------------------------------
if "%SKIP_WEB_BUILD%"=="1" (
  echo [2.4/5] Skipping Web UI build ^(--skip-web-build^)
) else (
  echo [2.4/5] Building Web UI ^(packages/app/dist^)
  pushd "%ROOT%" >nul
  call bun run --cwd packages/app build
  set "WEB_RC=!errorlevel!"
  popd >nul
  if not "!WEB_RC!"=="0" (
    echo [ERROR] Web UI build failed ^(rc=!WEB_RC!^)
    exit /b 1
  )
)

REM ---- Ensure Electron prebuilt binary is downloaded --------------------
REM Bun does not run untrusted postinstall scripts. Even after listing
REM `electron` under trustedDependencies, an existing install will not
REM re-trigger the script. We invoke install.js manually if dist/ is
REM missing so the dev / dist commands have a working `electron` binary.
if not exist "%DESKTOP%\node_modules\electron\dist\electron.exe" (
  echo [2.5/5] Electron prebuilt binary missing; running install.js
  call node "%DESKTOP%\node_modules\electron\install.js"
  if errorlevel 1 (
    echo [ERROR] electron install.js failed. Check network / proxy.
    exit /b 1
  )
)

REM ---- Bundle main + preload --------------------------------------------
echo [3/5] Bundling Electron main + preload via esbuild
pushd "%DESKTOP%" >nul
call bun run build:main
set "BUILD_RC=!errorlevel!"
popd >nul
if not "!BUILD_RC!"=="0" (
  echo [ERROR] esbuild failed ^(rc=!BUILD_RC!^)
  exit /b 1
)

REM ---- Copy sidecar + web resources -------------------------------------
echo [4/5] Copying sidecar binary + web assets into resources\
pushd "%DESKTOP%" >nul
call bun run copy:resources
set "COPY_RC=!errorlevel!"
popd >nul
if not "!COPY_RC!"=="0" (
  echo [ERROR] copy:resources failed ^(rc=!COPY_RC!^)
  exit /b 1
)

REM ---- Final action depending on subcommand -----------------------------
if /i "%CMD%"=="dev" (
  echo [5/5] Launching Electron dev session...
  echo        Close the window or press Ctrl+C to exit.
  pushd "%DESKTOP%" >nul
  call bun run start
  popd >nul
  exit /b !errorlevel!
)

if /i "%CMD%"=="dist" (
  echo [5/5] Packaging installer via electron-builder
  pushd "%DESKTOP%" >nul
  call bun run dist:win
  set "DIST_RC=!errorlevel!"
  popd >nul
  if not "!DIST_RC!"=="0" (
    echo [ERROR] electron-builder failed ^(rc=!DIST_RC!^)
    exit /b 1
  )
  echo.
  echo ============================================================
  echo  SUCCESS - installer at: %DESKTOP%\release\
  echo ============================================================
  exit /b 0
)

REM ---- Default `build` subcommand: leave artefacts ready, do not launch -
echo [5/5] Build artefacts ready
echo.
echo ============================================================
echo  SUCCESS
echo    Bundled main : %DESKTOP%\dist\main\main.cjs
echo    Sidecar copy : %DESKTOP%\resources\bin\
echo.
echo  Next:
echo    build-desktop.bat dev     ^(launch Electron locally^)
echo    build-desktop.bat dist    ^(produce Windows installer^)
echo ============================================================
exit /b 0

REM ========================================================================
:check_file
REM ========================================================================
if exist %1 (
  echo   [ok] %~1
  exit /b 0
)
echo   [missing] %~1
exit /b 1
