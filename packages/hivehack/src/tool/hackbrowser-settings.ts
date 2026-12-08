import path from "node:path"
import fs from "fs/promises"
import { Global } from "../global"

export namespace HackbrowserSettings {
  type Config = {
    /** When true, agents are allowed to invoke the hackbrowser crawler tool.
     *  Defaults to false so browser automation is opt-in. */
    enabled: boolean
  }

  const FILE = path.join(Global.Path.config, "hackbrowser-settings.json")
  const DEFAULT: Config = { enabled: false }

  let state: Config | undefined

  async function load(): Promise<Config> {
    if (state) return state
    try {
      const text = await Bun.file(FILE).text()
      const parsed = JSON.parse(text) as Partial<Config>
      state = {
        enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : DEFAULT.enabled,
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

  export async function isEnabled(): Promise<boolean> {
    return (await load()).enabled
  }

  export async function setEnabled(enabled: boolean) {
    const cfg = await load()
    cfg.enabled = enabled
    state = cfg
    await save()
  }
}
