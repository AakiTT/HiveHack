# @hivehack-io/desktop

Electron desktop shell for HiveHack. Wraps the existing Bun-compiled
`hivehack` server as a sidecar and renders the SolidJS Web UI in a native
window.

## Architecture

```
Electron Main (Node.js)
  ├── Sidecar manager  ──► spawns ./resources/bin/hivehack(.exe)
  │                          → bound to 127.0.0.1 on an ephemeral port
  ├── BrowserWindow    ──► loads http://127.0.0.1:<port>/  (sidecar serves SPA)
  └── IPC bridge        ──► exposes getServerUrl / openLogs / checkForUpdates
```

The sidecar is the **same** Bun binary produced by `build-exe.bat`; we do
not rewrite the backend. This keeps the `Bun.serve` / `Bun.file` /
`Bun.spawn` runtime intact and means PTY, MCP, and provider integrations
work without changes.

## Prerequisites

1. A built sidecar binary at `<repo>/dist-exe/hivehack(.exe)`.
   - Windows: run `build-exe.bat` from the repo root.
   - macOS / Linux: run the equivalent `bun build --compile --target=...`
     command and drop the binary into `dist-exe/`.
2. `bun install` at the repo root (this package's deps are workspaced in).

## Run in development

```powershell
# Build the sidecar first if you haven't already:
build-exe.bat

# Then from the repo root:
bun --cwd packages/desktop run dev
```

The first run compiles `electron/main.ts` + `electron/preload.ts` into
`dist/main/*.cjs` via esbuild, copies the sidecar binary into
`packages/desktop/resources/bin/`, and launches Electron.

## Build installers (M3)

```powershell
# Current platform
bun --cwd packages/desktop run dist

# Specific platform
bun --cwd packages/desktop run dist:win
bun --cwd packages/desktop run dist:mac
bun --cwd packages/desktop run dist:linux
```

Output appears in `packages/desktop/release/`.

> **Note:** electron-builder will only produce installers for platforms
> whose sidecar binaries exist under `dist-exe/`. For cross-builds, build
> the Bun binary in CI for each target before running `dist`.

## Auto-update (M4)

Auto-update is opt-in. Edit the `publish:` block in
[`electron-builder.yml`](./electron-builder.yml) to point at your release
feed (GitHub Releases, S3, generic, etc.). Without a feed, the in-app
"Check for updates..." action becomes a no-op explanation dialog.

To temporarily disable updates in a packaged build:

```
HIVEHACK_DISABLE_UPDATER=1
```

## Logs

Logs are written to the OS-standard location:

| OS      | Path                                                          |
|---------|---------------------------------------------------------------|
| Windows | `%USERPROFILE%\AppData\Roaming\HiveHack\logs\desktop.log`     |
| macOS   | `~/Library/Logs/HiveHack/desktop.log`                         |
| Linux   | `~/.config/HiveHack/logs/desktop.log`                         |

The tray menu has a "Open logs folder" shortcut.

## Deep links

The installer registers the `hivehack://` URI scheme. The renderer can
subscribe via the preload bridge:

```ts
window.hivehackDesktop.onDeepLink((url) => {
  // route to a session, etc.
})
```

## Files

```
packages/desktop/
  electron/
    main.ts          App lifecycle, window, security, IPC, deep-links
    preload.ts       Narrow IPC surface exposed via contextBridge
    sidecar.ts       Spawn + supervise the Bun hivehack binary
    paths.ts         Resolve binary / web / icon paths in dev & prod
    tray.ts          System tray menu
    updater.ts       electron-updater wiring (lazy, opt-in)
    logger.ts        electron-log configuration
  scripts/
    build.mjs        esbuild bundler for main + preload
    copy-resources.mjs  Copy sidecar binary into resources/bin
  resources/
    bin/             Platform-specific sidecar (gitignored)
    web/             Optional bundled web assets (gitignored)
    entitlements.mac.plist
  electron-builder.yml
  package.json
  tsconfig.json
```
