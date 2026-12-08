import path from "node:path"
import fs from "fs/promises"
import { Global } from "../global"

export namespace LoggingSettings {
  type Config = {
    /** When true, no log files are written to Global.Path.log.
     *  Defaults to true so logging is opt-in. */
    disabled: boolean
  }

  const FILE = path.join(Global.Path.config, "logging-settings.json")
  const DEFAULT: Config = { disabled: true }

  let state: Config | undefined

  async function load(): Promise<Config> {
    if (state) return state
    try {
      const text = await Bun.file(FILE).text()
      const parsed = JSON.parse(text) as Partial<Config>
      state = {
        disabled: typeof parsed.disabled === "boolean" ? parsed.disabled : DEFAULT.disabled,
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

  export async function isDisabled(): Promise<boolean> {
    return (await load()).disabled
  }

  export async function setDisabled(disabled: boolean) {
    const cfg = await load()
    cfg.disabled = disabled
    state = cfg
    await save()
  }
}
