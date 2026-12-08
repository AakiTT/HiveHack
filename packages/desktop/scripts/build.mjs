#!/usr/bin/env node
// Bundle Electron main & preload via esbuild into dist/main/*.cjs
// Usage: node scripts/build.mjs [--watch]
import { build, context } from "esbuild"
import fs from "node:fs"
import path from "node:path"
import url from "node:url"

const __dirname = path.dirname(url.fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, "..")
const watch = process.argv.includes("--watch")

// Static assets the renderer / splash needs alongside the bundled JS.
function copyStatics() {
  const srcSplash = path.join(root, "electron/splash/splash.html")
  const dstSplash = path.join(root, "dist/main/splash.html")
  fs.mkdirSync(path.dirname(dstSplash), { recursive: true })
  fs.copyFileSync(srcSplash, dstSplash)
  console.log(`[desktop] copied splash.html -> dist/main/`)
}

const shared = {
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  outExtension: { ".js": ".cjs" },
  sourcemap: true,
  logLevel: "info",
  // Electron, electron-log, electron-updater must stay external — they are
  // resolved by Electron's own Node at runtime, not bundled.
  external: ["electron", "electron-log", "electron-updater"],
  define: {
    "process.env.HIVEHACK_DESKTOP_VERSION": JSON.stringify(
      process.env.npm_package_version ?? "0.0.0-dev",
    ),
  },
}

const targets = [
  {
    entryPoints: [path.join(root, "electron/main.ts")],
    outfile: path.join(root, "dist/main/main.cjs"),
    ...shared,
  },
  {
    entryPoints: [path.join(root, "electron/preload.ts")],
    outfile: path.join(root, "dist/main/preload.cjs"),
    ...shared,
  },
]

if (watch) {
  const ctxs = await Promise.all(targets.map((t) => context(t)))
  await Promise.all(ctxs.map((c) => c.watch()))
  copyStatics()
  console.log("[desktop] esbuild watching...")
} else {
  await Promise.all(targets.map((t) => build(t)))
  copyStatics()
  console.log("[desktop] main + preload built -> dist/main/")

  // 自动化 V8 字节码加固 (Bytenode)
  try {
    console.log("[desktop][security] Checking for bytenode compiler...")
    import("node:child_process").then(({ execSync }) => {
      try {
        execSync("npx bytenode -v", { stdio: "ignore" })
        console.log("[desktop][security] Bytenode compiler found. Compiling main.cjs to V8 Bytecode (.jsc)...")
        
        const mainPath = path.join(root, "dist/main/main.cjs")
        // 使用临时编译脚本方案，彻底杜绝 Windows 命令行下引号、括号、斜杠的转义冲突
        const tempCompileScriptPath = path.join(root, "dist/main/compile-temp.cjs")
        const scriptContent = `const bytenode = require('bytenode');\nbytenode.compileFile({ filename: ${JSON.stringify(mainPath).replace(/\\/g, "/")} });\nprocess.exit(0);\n`
        fs.writeFileSync(tempCompileScriptPath, scriptContent, "utf8")

        // 运行同源 Electron 进程执行临时编译脚本
        execSync(`npx electron "${tempCompileScriptPath}"`, { stdio: "inherit" })

        // 编译完成后静默清除临时编译辅助文件
        try {
          fs.unlinkSync(tempCompileScriptPath)
        } catch (e) {}
        
        // 覆写原 cjs 作为轻量加载引导
        const bootstrapCode = `require('bytenode');\nrequire('./main.jsc');\n`
        fs.writeFileSync(mainPath, bootstrapCode, "utf8")
        console.log("[desktop][security] V8 Bytecode compilation successful. main.cjs is now protected!")
      } catch (e) {
        console.warn("[desktop][security] Bytenode compilation skipped. Run `npm install -g bytenode` or `npm install --save-dev bytenode` to enable V8 bytecode protection.")
      }
    })
  } catch (err) {
    // 忽略异常
  }
}
