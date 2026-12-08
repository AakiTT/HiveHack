# Desktop package guidelines

- This package's only job is to wrap the existing Bun `hivehack` server
  as an Electron sidecar. Never duplicate backend logic here. If the
  feature requires backend changes, do them in `packages/hivehack` and
  reach them via HTTP from the renderer.
- Renderer must remain HTTP-only against the sidecar. Do not enable
  `nodeIntegration` and do not broaden the preload surface for
  features that can be served by the existing routes.
- Spawn the binary with `windowsHide: true` and clean it up via
  `taskkill /T /F` on Windows so child PTYs / MITM proxies do not leak.
- Treat `dist-exe/` as the source of truth for the sidecar binary.
  `scripts/copy-resources.mjs` reads from there.
- Keep main + preload bundles below 1 MB; they are bundled with esbuild
  and any heavy dep belongs in the sidecar instead.
- `electron-builder.yml` must list every native asset the sidecar needs
  under `extraResources`, not under `files`, because Bun's compiled
  binary cannot be loaded from inside an asar archive.
