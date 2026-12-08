import { Log } from "@/util/log"
import { Context } from "../util/context"
import path from "path"
import { Project } from "./project"
import { State } from "./state"
import { iife } from "@/util/iife"
import { GlobalBus } from "@/bus/global"
import { Filesystem } from "@/util/filesystem"

interface Context {
  directory: string
  worktree: string
  project: Project.Info
}
const context = Context.create<Context>("instance")
const cache = new Map<string, Promise<Context>>()

// Windows paths are case-insensitive and may differ in separators or trailing
// slashes between the string the web UI sends (x-hivehack-directory) and the
// `worktree` we persist in the DB. The cache is keyed by this normalized form
// so Project.remove()'s dispose reliably matches the live instance instead of
// spinning up a fresh one and leaving the real one (with its file watchers and
// LSP child processes) holding an EBUSY lock on the folder.
function key(directory: string): string {
  const resolved = path.resolve(directory)
  const trimmed = resolved.length > 1 ? resolved.replace(/[\\/]+$/, "") : resolved
  return process.platform === "win32" ? trimmed.toLowerCase() : trimmed
}

const disposal = {
  all: undefined as Promise<void> | undefined,
}

export const Instance = {
  async provide<R>(input: { directory: string; init?: () => Promise<any>; fn: () => R }): Promise<R> {
    const cacheKey = key(input.directory)
    let existing = cache.get(cacheKey)
    if (!existing) {
      Log.Default.info("creating instance", { directory: input.directory })
      existing = iife(async () => {
        // Ensure the project directory exists on disk. It may have been removed
        // externally (e.g. after a reinstall or manual cleanup) while the DB
        // row still references it. Only recreate it when a project row still
        // knows the directory — otherwise a stale request arriving after
        // Project.remove() would resurrect an empty ghost folder.
        const { mkdirSync } = await import("fs")
        if (Project.knowsDirectory(input.directory)) {
          try { mkdirSync(input.directory, { recursive: true }) } catch {}
        }

        const { project, sandbox } = await Project.fromDirectory(input.directory)
        const ctx = {
          directory: input.directory,
          worktree: sandbox,
          project,
        }
        await context.provide(ctx, async () => {
          await input.init?.()
        })
        return ctx
      })
      cache.set(cacheKey, existing)
    }
    const ctx = await existing
    return context.provide(ctx, async () => {
      return input.fn()
    })
  },
  get directory() {
    return context.use().directory
  },
  get worktree() {
    return context.use().worktree
  },
  get project() {
    return context.use().project
  },
  /**
   * Check if a path is within the project boundary.
   * Returns true if path is inside Instance.directory OR Instance.worktree.
   * Paths within the worktree but outside the working directory should not trigger external_directory permission.
   */
  containsPath(filepath: string) {
    if (Filesystem.contains(Instance.directory, filepath)) return true
    // Legacy non-git projects may have worktree set to "/" which would match
    // ANY absolute path on Windows (resolving to the drive root). Skip the
    // worktree check in this case to preserve external_directory permissions.
    // Modern non-git projects use the actual directory as worktree, so this
    // branch should rarely trigger.
    if (Instance.worktree === "/") return false
    return Filesystem.contains(Instance.worktree, filepath)
  },
  state<S>(init: () => S, dispose?: (state: Awaited<S>) => Promise<void>): () => S {
    return State.create(() => Instance.directory, init, dispose)
  },
  // Invalidate the cached state produced by `init` in every directory without
  // disposing the instances themselves. Lets a config-derived state (e.g.
  // Provider list) rebuild lazily on next access while running sessions keep
  // their own state (and in-flight work) intact. Returns affected directories.
  invalidateState(init: () => unknown): string[] {
    return State.invalidate(init)
  },
  async dispose() {
    Log.Default.info("disposing instance", { directory: Instance.directory })
    await State.dispose(Instance.directory)
    cache.delete(key(Instance.directory))
    GlobalBus.emit("event", {
      directory: Instance.directory,
      payload: {
        type: "server.instance.disposed",
        properties: {
          directory: Instance.directory,
        },
      },
    })
  },
  async disposeAll() {
    if (disposal.all) return disposal.all

    disposal.all = iife(async () => {
      Log.Default.info("disposing all instances")
      const entries = [...cache.entries()]
      for (const [key, value] of entries) {
        if (cache.get(key) !== value) continue

        const ctx = await value.catch((error) => {
          Log.Default.warn("instance dispose failed", { key, error })
          return undefined
        })

        if (!ctx) {
          if (cache.get(key) === value) cache.delete(key)
          continue
        }

        if (cache.get(key) !== value) continue

        await context.provide(ctx, async () => {
          await Instance.dispose()
        })
      }
    }).finally(() => {
      disposal.all = undefined
    })

    return disposal.all
  },
}
