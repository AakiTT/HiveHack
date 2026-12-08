import fs from "fs/promises"
import { xdgData, xdgCache, xdgConfig, xdgState } from "xdg-basedir"
import path from "path"
import os from "os"

const app = "hivehack"

const data = xdgData ? path.join(xdgData, app) : path.join(os.homedir(), ".local", "share", app)
const cache = xdgCache ? path.join(xdgCache, app) : path.join(os.homedir(), ".cache", app)
const config = xdgConfig ? path.join(xdgConfig, app) : path.join(os.homedir(), ".config", app)
const state = xdgState ? path.join(xdgState, app) : path.join(os.homedir(), ".local", "state", app)

const exeDir = path.dirname(process.execPath)
const resources = process.env.HIVEHACK_RESOURCES_PATH
const runtimeBin = resources
  ? path.join(resources, "bin")
  : path.basename(exeDir).toLowerCase() === "bin" && path.basename(path.dirname(exeDir)).toLowerCase() === "resources"
    ? exeDir
    : path.join(exeDir, "resources", "bin")

// --- Projects path (runtime-configurable, persisted) ------------------------
// Priority: HIVEHACK_PROJECTS_PATH env > persisted override file > XDG default.
const projectsPathFile = path.join(config, "projects-path.json")
const envProjects = process.env.HIVEHACK_PROJECTS_PATH
const defaultProjects = path.join(data, "projects")

let projectsPath = envProjects || defaultProjects
if (!envProjects) {
  try {
    const parsed = JSON.parse(await Bun.file(projectsPathFile).text()) as { path?: string }
    if (typeof parsed.path === "string" && parsed.path) projectsPath = path.resolve(parsed.path)
  } catch {
    // no persisted override — keep default
  }
}

export namespace Global {
  export const Path = {
    // Allow override via HIVEHACK_TEST_HOME for test isolation
    get home() {
      return process.env.HIVEHACK_TEST_HOME || os.homedir()
    },
    data,
    bin: path.join(data, "bin"),
    log: path.join(data, "log"),
    cache,
    config,
    state,
    /**
     * 应用可执行文件所在目录。
     */
    exe: exeDir,
    get projects() {
      return projectsPath
    },
    get defaultProject() {
      return path.join(projectsPath, "Default")
    },
  }

  export namespace Projects {
    /** XDG default projects directory (used when no override is configured). */
    export function defaultPath() {
      return defaultProjects
    }

    /** True when HIVEHACK_PROJECTS_PATH env overrides the path (file override disabled). */
    export function envOverride() {
      return !!envProjects
    }

    /**
     * Set the projects directory. Empty string resets to the default.
     * Creates the directory, persists the override, and takes effect immediately.
     */
    export async function set(dir: string) {
      const next = dir.trim() ? path.resolve(dir.trim()) : defaultProjects
      await fs.mkdir(next, { recursive: true })
      projectsPath = next
      await fs.mkdir(config, { recursive: true }).catch(() => undefined)
      await Bun.file(projectsPathFile).write(JSON.stringify({ path: next }, null, 2))
      return next
    }
  }
}

await fs.mkdir(Global.Path.projects, { recursive: true }).catch(() => undefined)
await fs.mkdir(Global.Path.defaultProject, { recursive: true }).catch(() => undefined)

await Promise.all([
  fs.mkdir(Global.Path.data, { recursive: true }),
  fs.mkdir(Global.Path.config, { recursive: true }),
  fs.mkdir(Global.Path.state, { recursive: true }),
  fs.mkdir(Global.Path.log, { recursive: true }),
  fs.mkdir(Global.Path.bin, { recursive: true }),
])

const CACHE_VERSION = "21"

const version = await Bun.file(path.join(Global.Path.cache, "version"))
  .text()
  .catch(() => "0")

if (version !== CACHE_VERSION) {
  try {
    const contents = await fs.readdir(Global.Path.cache)
    await Promise.all(
      contents.map((item) =>
        fs.rm(path.join(Global.Path.cache, item), {
          recursive: true,
          force: true,
        }),
      ),
    )
  } catch (e) {}
  await Bun.file(path.join(Global.Path.cache, "version")).write(CACHE_VERSION)
}
