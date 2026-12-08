import { Flag } from "@/flag/flag"
import { lazy } from "@/util/lazy"
import path from "path"
import { existsSync } from "fs"
import { spawn, type ChildProcess } from "child_process"

const SIGKILL_TIMEOUT_MS = 200

export namespace Shell {
  export async function killTree(proc: ChildProcess, opts?: { exited?: () => boolean }): Promise<void> {
    const pid = proc.pid
    if (!pid || opts?.exited?.()) return

    if (process.platform === "win32") {
      await new Promise<void>((resolve) => {
        const killer = spawn("taskkill", ["/pid", String(pid), "/f", "/t"], { stdio: "ignore" })
        killer.once("exit", () => resolve())
        killer.once("error", () => resolve())
      })
      return
    }

    try {
      process.kill(-pid, "SIGTERM")
      await Bun.sleep(SIGKILL_TIMEOUT_MS)
      if (!opts?.exited?.()) {
        process.kill(-pid, "SIGKILL")
      }
    } catch (_e) {
      proc.kill("SIGTERM")
      await Bun.sleep(SIGKILL_TIMEOUT_MS)
      if (!opts?.exited?.()) {
        proc.kill("SIGKILL")
      }
    }
  }
  const BLACKLIST = new Set(["fish", "nu"])

  // Validate that a shell path actually points to an existing executable.
  // Stale SHELL env vars (e.g. left over from an uninstalled Git for Windows)
  // would otherwise propagate into spawn() and crash with ENOENT on every tool
  // call.
  function isUsable(p: string | undefined | null): p is string {
    if (!p) return false
    // On Windows, C:\Windows\System32\bash.exe is the WSL launcher stub. It
    // exists on virtually every modern Windows install but spawn()s with
    // ENOENT when WSL itself is not installed/initialized. Treat it as
    // unusable so we fall through to Git Bash / cmd.exe instead.
    if (process.platform === "win32") {
      try {
        const sys32 = path.join(process.env.SystemRoot || "C:\\Windows", "System32").toLowerCase()
        const wow64 = path.join(process.env.SystemRoot || "C:\\Windows", "SysWOW64").toLowerCase()
        const lower = p.toLowerCase()
        const base = path.win32.basename(lower)
        if ((base === "bash.exe" || base === "wsl.exe") && (lower.startsWith(sys32) || lower.startsWith(wow64))) {
          return false
        }
      } catch {
        // fall through to existsSync
      }
    }
    try {
      return existsSync(p)
    } catch {
      return false
    }
  }

  function fallback() {
    if (process.platform === "win32") {
      // Windows ships native curl, ping, nslookup, where, dir, etc. that work
      // perfectly in cmd.exe. We deliberately do NOT auto-discover Git Bash
      // because:
      //   1. Node spawn({ shell }) struggles with paths containing spaces
      //      ("C:\Program Files\Git\bin\bash.exe" → ENOENT in some cases).
      //   2. Bash translates Windows paths in unexpected ways (/c/Users/...).
      //   3. Users have explicitly asked us not to use bash on Windows.
      // To opt back into Git Bash, set HIVEHACK_GIT_BASH_PATH=...\bash.exe.
      if (isUsable(Flag.HIVEHACK_GIT_BASH_PATH)) return Flag.HIVEHACK_GIT_BASH_PATH!
      return process.env.COMSPEC || "cmd.exe"
    }
    if (process.platform === "darwin") return "/bin/zsh"
    const bash = Bun.which("bash")
    if (isUsable(bash)) return bash!
    return "/bin/sh"
  }

  // SHELL is a Unix convention. On Windows it's commonly stale (e.g. left
  // over from an uninstalled Git Bash, or pointing at the WSL stub). Native
  // Windows tools (curl, ping, nslookup, ...) work fine in cmd.exe, so we
  // ignore SHELL on Windows and rely on the fallback chain.
  export const preferred = lazy(() => {
    if (process.platform !== "win32") {
      const s = process.env.SHELL
      if (isUsable(s)) return s
    }
    return fallback()
  })

  export const acceptable = lazy(() => {
    if (process.platform !== "win32") {
      const s = process.env.SHELL
      if (isUsable(s) && !BLACKLIST.has(path.basename(s))) return s
    }
    return fallback()
  })
}
