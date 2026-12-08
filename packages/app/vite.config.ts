import { defineConfig } from "vite"
import desktopPlugin from "./vite"

export default defineConfig({
  plugins: [desktopPlugin] as any,
  server: {
    host: "0.0.0.0",
    allowedHosts: true,
    port: 3000,
  },
  build: {
    target: "esnext",
    // Source maps are needed to translate minified production stack traces
    // (e.g. `TypeError: n(...) is not a function at .../index-xxxx.js:2:16037`)
    // back to the original source. Without them, intermittent runtime errors
    // are nearly impossible to diagnose. The .map files ship with the app.
    sourcemap: true,
  },
})
