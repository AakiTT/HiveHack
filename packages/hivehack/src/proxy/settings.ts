import path from "node:path"
import fs from "fs/promises"
import { Global } from "../global"

export namespace ProxySettings {
  type Config = {
    /** When true, ingest skips requests with the same method+normalized_path
     *  (+ body/query hash) within a session and does NOT call proxy-agent. */
    dedupeEnabled: boolean
  }

  const FILE = path.join(Global.Path.config, "proxy-settings.json")
  const DEFAULT: Config = { dedupeEnabled: true }

  let state: Config | undefined

  async function load(): Promise<Config> {
    if (state) return state
    try {
      const text = await Bun.file(FILE).text()
      const parsed = JSON.parse(text) as Partial<Config>
      state = {
        dedupeEnabled: typeof parsed.dedupeEnabled === "boolean" ? parsed.dedupeEnabled : DEFAULT.dedupeEnabled,
      }
    } catch {
      state = { ...DEFAULT }
    }
    return state
  }

  async function save() {
    if (!state) return
    await fs.mkdir(Global.Path.config, { recursive: true }).catch(() => undefined)
    await Bun.file(FILE).write(JSON.stringify(state, null, 2))
  }

  export async function get(): Promise<Config> {
    const cfg = await load()
    return { ...cfg }
  }

  export async function isDedupeEnabled(): Promise<boolean> {
    return (await load()).dedupeEnabled
  }

  export async function setDedupe(enabled: boolean) {
    const cfg = await load()
    cfg.dedupeEnabled = enabled
    state = cfg
    await save()
  }
}
