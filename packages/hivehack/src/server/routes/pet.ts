// Pet routes — manage desktop pet sprite files.
//
// Pets live under <Global.Path.data>/pets/<id>/{pet.json,spritesheet.<ext>}.
// On first request the bundled defaults under `<repo>/pet/` (dev) or
// `process.resourcesPath/pet/` (packaged) are copied into the data dir if
// the data dir is empty.

import { Hono } from "hono"
import { describeRoute, validator } from "hono-openapi"
import path from "path"
import fs from "fs/promises"
import { existsSync } from "fs"
import z from "zod"
import { Global } from "../../global"
import { lazy } from "../../util/lazy"
import { Log } from "../../util/log"
import { errors } from "../error"

const log = Log.create({ service: "pet-routes" })

const PETS_DIR = path.join(Global.Path.data, "pets")

const BUILTIN_PET_CANDIDATES = [
  path.resolve(import.meta.dir, "..", "..", "..", "..", "..", "pet"),
  process.resourcesPath ? path.join(process.resourcesPath, "pet") : "",
].filter(Boolean)

await fs.mkdir(PETS_DIR, { recursive: true }).catch(() => undefined)

// Map common image extensions to a content-type for sprite serving.
const MIME_BY_EXT: Record<string, string> = {
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".png": "image/png",
  ".apng": "image/apng",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
}

// Pick a file extension from a mime type or original file name. Falls back to
// `.webp` so legacy uploads keep working.
function pickExt(mime: string, name: string): string {
  const fromName = path.extname(name).toLowerCase()
  if (fromName && MIME_BY_EXT[fromName]) return fromName
  for (const [ext, m] of Object.entries(MIME_BY_EXT)) {
    if (m === mime.toLowerCase()) return ext
  }
  return ".webp"
}

async function seedBuiltinPets() {
  try {
    const entries = await fs.readdir(PETS_DIR).catch(() => [])
    if (entries.length > 0) return
    const builtinDir = BUILTIN_PET_CANDIDATES.find((p) => existsSync(p))
    if (!builtinDir) return
    const builtins = await fs.readdir(builtinDir)
    for (const dir of builtins) {
      const src = path.join(builtinDir, dir)
      const stat = await fs.stat(src).catch(() => null)
      if (!stat?.isDirectory()) continue
      const dest = path.join(PETS_DIR, dir)
      await fs.cp(src, dest, { recursive: true })
      log.info("seeded builtin pet", { dir })
    }
  } catch (e) {
    log.warn("failed to seed builtin pets", { error: String(e) })
  }
}
void seedBuiltinPets()

type PetMeta = {
  id: string
  displayName: string
  description?: string
  spritesheetPath: string
  kind?: string
}

// Mood keys understood by the frontend speech bubble. Pets may override any
// subset; missing moods fall back to DEFAULT_DIALOGUE.
type Mood =
  | "idle"
  | "greet"
  | "thinking"
  | "vuln_found"
  | "vuln_critical"
  | "vuln_high"
  | "task_done"
  | "error"
  | "permission"
  | "compact"

type Dialogue = Partial<Record<Mood, string[]>>

const DEFAULT_DIALOGUE: Required<Dialogue> = {
  idle: [
    "嘿，记得喝水。",
    "在静默扫描，有空陪我玩吗？",
    "保持节奏，慢慢来。",
    "我在这儿，有需要叫我。",
    "信息收集是渗透的第一步，急不得。",
    "社工字典生成中，稍等片刻。",
    "指纹识别完毕，目标轮廓渐渐清晰。",
    "旁路还没走完，别急着打正门。",
    "子域名爆破跑着呢，先喝口茶。",
    "攻击面还没摸清，稳住。",
    "JS 文件里藏着宝，细读慢分析。",
  ],
  greet: [
    "你来啦，开始干活吧！",
    "工作台准备就绪。",
    "新目标上线，开始侦察！",
    "渗透测试启动，范围已确认。",
    "授权书在手，放心打！",
  ],
  thinking: [
    "让我想想…",
    "正在分析，给我几秒。",
    "Payload 怎么构造…思考中。",
    "这个参数看起来可注入，让我验证一下。",
    "认证逻辑有点奇怪，梳理一遍。",
    "JWT 解码看看 payload 里有什么…",
    "响应包里有料，帮你提取关键字段。",
    "CORS 策略很松，深挖一下。",
    "这条路径没鉴权？再确认一次。",
  ],
  vuln_found: [
    "发现新漏洞！",
    "锁定一个新弱点。",
    "啊哈，这里有戏！",
    "未授权访问，已记录。",
    "IDOR 出现了！换个 ID 试试。",
    "接口返回了敏感字段，别放过。",
    "目录遍历确认，路径已记录。",
    "弱口令命中，凭证到手。",
    "SQL 注入点锁定，开始提数据。",
    "XSS 打通了，cookie 已拿到。",
    "越权成功，记录截图留证。",
    "SSRF 响应异常，内网可达！",
  ],
  vuln_critical: [
    "严重漏洞！立刻处理。",
    "拿到 CRITICAL，盯紧别让它跑。",
    "RCE 确认！命令执行成功，最高优先级。",
    "SQL 注入可写 shell，立刻上报！",
    "未授权 admin 访问，CRITICAL 拉满。",
    "密钥硬编码泄露，影响面极大，马上处置。",
    "反序列化 RCE，直接 getshell，告警！",
  ],
  vuln_high: [
    "高危漏洞，记得跟进。",
    "一个高危等着你处理。",
    "存储型 XSS，影响所有用户，高危！",
    "越权读取他人数据，高危已记录。",
    "未加密传输敏感信息，高危确认。",
    "文件上传无过滤，高危风险。",
  ],
  task_done: [
    "本轮结束。",
    "干得漂亮，下一目标？",
    "渗透报告素材收集完毕，开始写报告吧。",
    "这个目标打完了，战利品都在这儿。",
    "测试周期结束，漏洞清单已就绪。",
    "复测通过，修复有效。",
  ],
  error: [
    "出错了，看看终端日志？",
    "嗯，出了点状况。",
    "Payload 没打通，换个姿势。",
    "WAF 拦了，试试绕过规则。",
    "证书有问题，先忽略继续。",
    "连接超时，目标可能下线或有防火墙。",
    "扫描被 ban IP 了，换个节点？",
    "响应 403，看看有没有绕过思路。",
  ],
  permission: [
    "等下，需要你确认。",
    "工具动作前请先点头。",
    "这步操作有风险，授权了吗？",
    "超出测试范围？先确认一下。",
  ],
  compact: [
    "上下文整理完毕。",
    "日志压缩完成，继续渗透。",
    "长上下文裁剪好了，思路更清晰了。",
  ],
}

// Resolve the actual sprite file inside a pet folder. Honors `spritesheetPath`
// from pet.json first, then falls back to scanning for any `spritesheet.*`
// (so legacy folders without explicit metadata still serve correctly).
async function resolveSpritePath(folder: string): Promise<string | undefined> {
  const dir = path.join(PETS_DIR, folder)
  if (!existsSync(dir)) return
  const metaPath = path.join(dir, "pet.json")
  if (existsSync(metaPath)) {
    const meta = await fs.readFile(metaPath, "utf-8").then((t) => JSON.parse(t) as PetMeta).catch(() => null)
    if (meta?.spritesheetPath) {
      const candidate = path.join(dir, meta.spritesheetPath)
      if (existsSync(candidate)) return candidate
    }
  }
  const files = await fs.readdir(dir).catch(() => [])
  const sprite = files.find((f) => /^spritesheet\.[a-z0-9]+$/i.test(f))
  return sprite ? path.join(dir, sprite) : undefined
}

async function listPets(): Promise<Array<{ id: string; folder: string; meta: PetMeta }>> {
  const entries = await fs.readdir(PETS_DIR).catch(() => [])
  const result: Array<{ id: string; folder: string; meta: PetMeta }> = []
  for (const entry of entries) {
    const folder = path.join(PETS_DIR, entry)
    const stat = await fs.stat(folder).catch(() => null)
    if (!stat?.isDirectory()) continue
    const metaPath = path.join(folder, "pet.json")
    if (!existsSync(metaPath)) continue
    try {
      const meta = JSON.parse(await fs.readFile(metaPath, "utf-8")) as PetMeta
      result.push({ id: meta.id ?? entry, folder: entry, meta })
    } catch (e) {
      log.warn("invalid pet.json", { folder: entry, error: String(e) })
    }
  }
  return result
}

function safeFolder(folder: string) {
  return !folder.includes("..") && !folder.includes("/") && !folder.includes("\\")
}

export const PetRoutes = lazy(() =>
  new Hono()
    .get(
      "/",
      describeRoute({
        summary: "List pets",
        description: "List all available desktop pet sprites.",
        operationId: "pet.list",
        responses: { 200: { description: "OK" } },
      }),
      async (c) => {
        const pets = await listPets()
        return c.json(
          pets.map((p) => ({
            id: p.id,
            folder: p.folder,
            displayName: p.meta.displayName,
            description: p.meta.description,
            kind: p.meta.kind,
            spritesheetPath: p.meta.spritesheetPath,
          })),
        )
      },
    )
    .get(
      "/:folder/sprite",
      describeRoute({
        summary: "Get pet sprite image",
        description: "Returns the spritesheet image for a given pet folder.",
        operationId: "pet.sprite",
        responses: { 200: { description: "OK" }, ...errors(404) },
      }),
      async (c) => {
        const folder = c.req.param("folder")
        if (!safeFolder(folder)) return c.json({ error: "invalid folder" }, 400)
        const spritePath = await resolveSpritePath(folder)
        if (!spritePath) return c.json({ error: "not found" }, 404)
        const ext = path.extname(spritePath).toLowerCase()
        return new Response(Bun.file(spritePath), {
          headers: {
            "Content-Type": MIME_BY_EXT[ext] ?? "application/octet-stream",
            "Cache-Control": "public, max-age=300",
          },
        })
      },
    )
    .get(
      "/:folder/dialogue",
      describeRoute({
        summary: "Get pet dialogue",
        description:
          "Returns mood → phrases mapping for a pet. Merges DEFAULT_DIALOGUE with the pet's optional dialogue.json overrides.",
        operationId: "pet.dialogue",
        responses: { 200: { description: "OK" }, ...errors(404) },
      }),
      async (c) => {
        const folder = c.req.param("folder")
        if (!safeFolder(folder)) return c.json({ error: "invalid folder" }, 400)
        const dir = path.join(PETS_DIR, folder)
        if (!existsSync(dir)) return c.json({ error: "not found" }, 404)
        const overridePath = path.join(dir, "dialogue.json")
        let override: Dialogue = {}
        if (existsSync(overridePath)) {
          override = await fs
            .readFile(overridePath, "utf-8")
            .then((t) => JSON.parse(t) as Dialogue)
            .catch(() => ({}))
        }
        const merged: Required<Dialogue> = { ...DEFAULT_DIALOGUE }
        for (const key of Object.keys(override) as Mood[]) {
          const phrases = override[key]
          if (Array.isArray(phrases) && phrases.length > 0) merged[key] = phrases.filter((p) => typeof p === "string")
        }
        return c.json(merged)
      },
    )
    .post(
      "/upload",
      describeRoute({
        summary: "Upload a new pet",
        description:
          "Upload a new pet with metadata and spritesheet. Multipart form-data. Supports webp, gif, png, apng, jpg, svg.",
        operationId: "pet.upload",
        responses: { 200: { description: "OK" }, ...errors(400) },
      }),
      async (c) => {
        const form = await c.req.formData().catch(() => null)
        if (!form) return c.json({ error: "expected multipart/form-data" }, 400)
        const id = String(form.get("id") || "").trim().replace(/[^a-zA-Z0-9-_]/g, "")
        const displayName = String(form.get("displayName") || "").trim()
        const description = String(form.get("description") || "").trim()
        const kind = String(form.get("kind") || "creature").trim()
        const file = form.get("spritesheet")
        if (!id || !displayName || !(file instanceof File)) {
          return c.json({ error: "id, displayName and spritesheet are required" }, 400)
        }
        if (!file.type.startsWith("image/")) {
          return c.json({ error: "spritesheet must be an image" }, 400)
        }
        const ext = pickExt(file.type, file.name)
        const folder = `${id}.codex-pet`
        const dir = path.join(PETS_DIR, folder)
        await fs.mkdir(dir, { recursive: true })

        // Replacing an existing pet: remove any previous spritesheet.* so we
        // don't end up serving a stale one when the extension changes.
        const old = await fs.readdir(dir).catch(() => [])
        for (const f of old) {
          if (/^spritesheet\.[a-z0-9]+$/i.test(f)) {
            await fs.rm(path.join(dir, f), { force: true }).catch(() => undefined)
          }
        }

        const buffer = Buffer.from(await file.arrayBuffer())
        const spriteFile = `spritesheet${ext}`
        await fs.writeFile(path.join(dir, spriteFile), buffer)
        const meta: PetMeta = {
          id,
          displayName,
          description: description || undefined,
          spritesheetPath: spriteFile,
          kind,
        }
        await fs.writeFile(path.join(dir, "pet.json"), JSON.stringify(meta, null, 2))
        log.info("pet uploaded", { id, folder, ext })
        return c.json({ folder, ...meta })
      },
    )
    .delete(
      "/:folder",
      describeRoute({
        summary: "Delete a pet",
        operationId: "pet.delete",
        responses: { 200: { description: "OK" }, ...errors(404) },
      }),
      validator("param", z.object({ folder: z.string() })),
      async (c) => {
        const folder = c.req.param("folder")
        if (!safeFolder(folder)) return c.json({ error: "invalid folder" }, 400)
        const dir = path.join(PETS_DIR, folder)
        if (!existsSync(dir)) return c.json({ error: "not found" }, 404)
        await fs.rm(dir, { recursive: true, force: true })
        log.info("pet deleted", { folder })
        return c.json({ ok: true })
      },
    ),
)
