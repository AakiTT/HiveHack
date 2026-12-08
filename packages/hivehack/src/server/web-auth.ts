import path from "node:path"
import fs from "fs/promises"
import { Global } from "../global"
import { Flag } from "../flag/flag"
import { Log } from "../util/log"

export namespace WebAuth {
  const log = Log.create({ service: "web-auth" })

  type Config = {
    enabled: boolean
    username: string
    passwordHash: string | null
  }

  const FILE = path.join(Global.Path.config, "web-auth.json")
  // 供本机内部组件（如 hackbrowser worker）复用的口令文件，权限收紧。
  // 仅在用户主动设置密码时写入，便于同机进程免配置认证。
  const SECRET_FILE = path.join(Global.Path.config, "web-auth.secret")
  // 默认不开启认证：本机使用无需登录；对外暴露时再通过界面或环境变量启用。
  const DEFAULT: Config = { enabled: false, username: "hivehack", passwordHash: null }

  let state: Config | undefined

  async function load(): Promise<Config> {
    if (state) return state
    try {
      const text = await Bun.file(FILE).text()
      const parsed = JSON.parse(text) as Partial<Config>
      state = {
        enabled: !!parsed.enabled,
        username: typeof parsed.username === "string" && parsed.username ? parsed.username : DEFAULT.username,
        passwordHash: typeof parsed.passwordHash === "string" && parsed.passwordHash ? parsed.passwordHash : null,
      }
    } catch {
      // 无配置文件：默认关闭认证，不生成凭据、不落盘。
      state = {
        enabled: false,
        username: Flag.HIVEHACK_SERVER_USERNAME ?? DEFAULT.username,
        passwordHash: null,
      }
    }
    return state
  }

  async function save() {
    if (!state) return
    await fs.mkdir(Global.Path.config, { recursive: true }).catch(() => undefined)
    await Bun.file(FILE).write(JSON.stringify(state, null, 2))
  }

  async function saveSecret(password: string) {
    await fs.mkdir(Global.Path.config, { recursive: true }).catch(() => undefined)
    await Bun.file(SECRET_FILE).write(password)
    await fs.chmod(SECRET_FILE, 0o600).catch(() => undefined)
  }

  /**
   * 本机内部组件可用的口令：环境变量优先，其次是首次生成/最近一次修改时落盘的 secret。
   * 仅在密码由本程序管理时存在；用户手工改过密码且未用 env 时返回 null。
   */
  export async function localPassword(): Promise<string | null> {
    if (Flag.HIVEHACK_SERVER_PASSWORD) return Flag.HIVEHACK_SERVER_PASSWORD
    try {
      const value = (await Bun.file(SECRET_FILE).text()).trim()
      return value || null
    } catch {
      return null
    }
  }

  /** Whether any auth gate is active (either UI-configured or env var). */
  export async function isEnabled(): Promise<boolean> {
    const cfg = await load()
    if (cfg.enabled && cfg.passwordHash) return true
    return !!Flag.HIVEHACK_SERVER_PASSWORD
  }

  /** Public status (never includes the password/hash). */
  export async function status(): Promise<{ enabled: boolean; username: string; source: "config" | "env" | "none" }> {
    const cfg = await load()
    if (cfg.enabled && cfg.passwordHash) return { enabled: true, username: cfg.username, source: "config" }
    if (Flag.HIVEHACK_SERVER_PASSWORD)
      return { enabled: true, username: Flag.HIVEHACK_SERVER_USERNAME ?? "hivehack", source: "env" }
    return { enabled: false, username: cfg.username, source: "none" }
  }

  /** Verify Basic-auth credentials. Config storage takes precedence over env var. */
  export async function verify(username: string, password: string): Promise<boolean> {
    const cfg = await load()
    if (cfg.enabled && cfg.passwordHash) {
      if (username !== cfg.username) return false
      try {
        return await Bun.password.verify(password, cfg.passwordHash)
      } catch (err) {
        log.error("verify failed", { error: err })
        return false
      }
    }
    if (Flag.HIVEHACK_SERVER_PASSWORD) {
      const expected = Flag.HIVEHACK_SERVER_USERNAME ?? "hivehack"
      return username === expected && password === Flag.HIVEHACK_SERVER_PASSWORD
    }
    return false
  }

  export async function set(input: { username?: string; password: string }) {
    if (!input.password || input.password.length < 1) throw new Error("password required")
    const cfg = await load()
    cfg.enabled = true
    if (input.username) cfg.username = input.username
    cfg.passwordHash = await Bun.password.hash(input.password, { algorithm: "argon2id" })
    state = cfg
    await save()
    await saveSecret(input.password)
  }

  export async function clear() {
    const cfg = await load()
    cfg.enabled = false
    cfg.passwordHash = null
    state = cfg
    await save()
  }
}
