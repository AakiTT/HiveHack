import { Hono } from "hono"
import { describeRoute, validator, resolver } from "hono-openapi"
import z from "zod"
import { Skill } from "../../skill/skill"
import { SkillIndex } from "../../skill/index-engine"
import { SkillContext } from "../../skill/context"
import { KillChain } from "../../skill/killchain"
import { SkillSigning } from "../../skill/signing"
import { Discovery } from "../../skill/discovery"
import { Config } from "../../config/config"
import { Global } from "../../global"
import { modify, applyEdits } from "jsonc-parser"
import { errors } from "../error"
import { lazy } from "../../util/lazy"

const SkillSummary = z.object({
  name: z.string(),
  description: z.string(),
  verified: z.string().optional(),
  source: z.enum(["builtin", "external"]).optional(),
  category: z.string().optional(),
  owasp_id: z.string().optional(),
  version: z.string().optional(),
  author: z.string().optional(),
  tags: z.array(z.string()).optional(),
  tech_stack: z.array(z.string()).optional(),
  cwe_ids: z.array(z.string()).optional(),
  chains_with: z.array(z.string()).optional(),
})

export const SkillRoutes = lazy(() =>
  new Hono()
    .get(
      "/",
      describeRoute({
        summary: "List skills",
        description: "Get all available skills with verification status.",
        operationId: "skill.list",
        responses: {
          200: {
            description: "List of skills",
            content: {
              "application/json": {
                schema: resolver(z.array(SkillSummary)),
              },
            },
          },
        },
      }),
      async (c) => {
        const skills = await Skill.all()
        return c.json(
          skills.map((s) => ({
            name: s.name,
            description: s.description,
            verified: s.verified,
            source: s.source,
            category: s.category,
            owasp_id: s.owasp_id,
            version: s.version,
            author: s.author,
            tags: s.tags,
            tech_stack: s.tech_stack,
            cwe_ids: s.cwe_ids,
            chains_with: s.chains_with,
          })),
        )
      },
    )
    .get(
      "/search",
      describeRoute({
        summary: "Search skills",
        description: "Search skills by keyword, tech stack, CWE, or category.",
        operationId: "skill.search",
        responses: {
          200: {
            description: "Search results",
            content: {
              "application/json": {
                schema: resolver(z.array(SkillSummary)),
              },
            },
          },
        },
      }),
      validator(
        "query",
        z.object({
          q: z.string().optional(),
          tech: z.string().optional(),
          cwe: z.string().optional(),
          category: z.string().optional(),
          tag: z.string().optional(),
          source: z.enum(["builtin", "external"]).optional(),
        }),
      ),
      async (c) => {
        await SkillIndex.rebuild()
        const { q, tech, cwe, category, tag, source } = c.req.valid("query")

        let results: SkillIndex.Entry[]
        if (source) results = SkillIndex.bySource(source)
        else if (cwe) results = SkillIndex.byCWE(cwe)
        else if (tech) results = SkillIndex.byTechStack(tech.split(","))
        else if (category) results = SkillIndex.byCategory(category)
        else if (tag) results = SkillIndex.byTag(tag)
        else if (q) results = SkillIndex.search(q)
        else results = SkillIndex.all()

        return c.json(results)
      },
    )
    .get(
      "/context",
      describeRoute({
        summary: "Get loaded skills",
        description: "Get skills currently loaded in agent context.",
        operationId: "skill.context",
        responses: {
          200: {
            description: "Context state",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    active: z.array(z.string()),
                    tokens: z.number(),
                  }),
                ),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json({
          active: SkillContext.active(),
          tokens: SkillContext.tokenCount(),
        })
      },
    )
    .post(
      "/chain",
      describeRoute({
        summary: "Kill chain analysis",
        description: "Analyze findings for kill chain opportunities.",
        operationId: "skill.chain",
        responses: {
          200: {
            description: "Kill chain analysis results",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    chains: z.array(
                      z.object({
                        skills: z.array(z.string()),
                        combined_severity: z.string(),
                        description: z.string(),
                        next_steps: z.array(z.string()),
                      }),
                    ),
                    summary: z.string(),
                  }),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "json",
        z.object({
          findings: z.array(
            z.object({
              skill_id: z.string(),
              severity: z.enum(["info", "low", "medium", "high", "critical"]),
              cwe_id: z.string().optional(),
              tech_stack: z.array(z.string()).optional(),
            }),
          ),
        }),
      ),
      async (c) => {
        await SkillIndex.rebuild()
        const { findings } = c.req.valid("json")
        const chains = KillChain.analyze(findings)
        const summary = KillChain.summary(findings)
        return c.json({ chains, summary })
      },
    )
    .get(
      "/:name",
      describeRoute({
        summary: "Get skill detail",
        description: "Get a single skill with full content.",
        operationId: "skill.get",
        responses: {
          200: {
            description: "Skill detail",
            content: {
              "application/json": {
                schema: resolver(Skill.Info),
              },
            },
          },
          ...errors(404),
        },
      }),
      async (c) => {
        const name = c.req.param("name")
        const skill = await Skill.get(name)
        if (!skill) return c.json({ error: `Skill "${name}" not found` }, 404)
        return c.json(skill)
      },
    )
    .post(
      "/:name/verify",
      describeRoute({
        summary: "Verify skill integrity",
        description: "Re-verify a skill's SHA-256 hash and signature.",
        operationId: "skill.verify",
        responses: {
          200: {
            description: "Verification result",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    name: z.string(),
                    verified: z.string(),
                  }),
                ),
              },
            },
          },
          ...errors(404),
        },
      }),
      async (c) => {
        const name = c.req.param("name")
        const skill = await Skill.get(name)
        if (!skill) return c.json({ error: `Skill "${name}" not found` }, 404)

        const fileContent = await Bun.file(skill.location).text()
        const verified = await SkillSigning.verify({
          content: fileContent,
          sha256: skill.sha256,
          signature: skill.signature,
          signed_by: skill.signed_by,
        })
        return c.json({ name, verified })
      },
    )
    .post(
      "/install",
      describeRoute({
        summary: "Install skill from URL",
        description: "Download and install a skill from a remote URL or registry.",
        operationId: "skill.install",
        responses: {
          200: {
            description: "Installed skill names",
            content: {
              "application/json": {
                schema: resolver(z.object({ installed: z.array(z.string()) })),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "json",
        z.object({
          url: z.string().describe("URL to skill registry or individual skill"),
        }),
      ),
      async (c) => {
        const { url } = c.req.valid("json")
        const dirs = await Discovery.pull(url)
        const names = dirs.map((d) => d.split("/").pop() ?? d)
        return c.json({ installed: names })
      },
    )
    .delete(
      "/:name",
      describeRoute({
        summary: "Remove a skill",
        description: "Remove a locally cached remote skill.",
        operationId: "skill.remove",
        responses: {
          200: {
            description: "Removal result",
            content: {
              "application/json": {
                schema: resolver(z.object({ removed: z.boolean(), name: z.string() })),
              },
            },
          },
          ...errors(404),
        },
      }),
      async (c) => {
        const name = c.req.param("name")
        const skill = await Skill.get(name)
        if (!skill) return c.json({ error: `Skill "${name}" not found` }, 404)

        const cacheDir = Discovery.dir()
        const skillDir = `${cacheDir}/${name}`
        if (skill.location.startsWith(cacheDir)) {
          const { existsSync, rmSync } = await import("fs")
          if (existsSync(skillDir)) {
            rmSync(skillDir, { recursive: true })
            // Remove from in-memory cache so subsequent list() calls reflect the deletion.
            const cached = await Skill.state()
            delete cached.skills[name]
            return c.json({ removed: true, name })
          }
        }
        return c.json({ error: "Only cached remote skills can be removed" }, 400 as never)
      },
    )
    .post(
      "/:name/enable",
      describeRoute({
        summary: "Enable a skill",
        description: "Remove a skill from the disabled list in config.",
        operationId: "skill.enable",
        responses: {
          200: {
            description: "Enable result",
            content: {
              "application/json": {
                schema: resolver(z.object({ name: z.string(), enabled: z.boolean() })),
              },
            },
          },
        },
      }),
      async (c) => {
        const name = c.req.param("name")
        const config = await Config.get()
        // Mutate the cached state's array in place so subsequent Config.get()
        // calls reflect the change immediately (Instance.state caches the result
        // and there is no invalidation hook). If the array doesn't yet exist,
        // attach a fresh one so future mutations have somewhere to land.
        if (!config.skills) (config as { skills?: { disabled?: string[] } }).skills = {}
        if (!config.skills!.disabled) config.skills!.disabled = []
        const list = config.skills!.disabled!
        const idx = list.indexOf(name)
        if (idx >= 0) list.splice(idx, 1)

        const configPath = `${Global.Path.config}/hivehack.json`
        const raw = (await Bun.file(configPath).exists()) ? await Bun.file(configPath).text() : "{}"
        const edits = modify(raw, ["skills", "disabled"], list.length > 0 ? list : undefined, {
          formattingOptions: { tabSize: 2, insertSpaces: true },
        })
        await Bun.write(configPath, applyEdits(raw, edits))

        return c.json({ name, enabled: true })
      },
    )
    .post(
      "/:name/disable",
      describeRoute({
        summary: "Disable a skill",
        description: "Add a skill to the disabled list in config.",
        operationId: "skill.disable",
        responses: {
          200: {
            description: "Disable result",
            content: {
              "application/json": {
                schema: resolver(z.object({ name: z.string(), enabled: z.boolean() })),
              },
            },
          },
        },
      }),
      async (c) => {
        const name = c.req.param("name")
        const config = await Config.get()
        if (!config.skills) (config as { skills?: { disabled?: string[] } }).skills = {}
        if (!config.skills!.disabled) config.skills!.disabled = []
        const list = config.skills!.disabled!
        if (!list.includes(name)) list.push(name)

        const configPath = `${Global.Path.config}/hivehack.json`
        const raw = (await Bun.file(configPath).exists()) ? await Bun.file(configPath).text() : "{}"
        const edits = modify(raw, ["skills", "disabled"], list, {
          formattingOptions: { tabSize: 2, insertSpaces: true },
        })
        await Bun.write(configPath, applyEdits(raw, edits))

        return c.json({ name, enabled: false })
      },
    )
    .post(
      "/upload",
      describeRoute({
        summary: "Upload local skill files",
        description:
          "Install one or more local SKILL.md files (or any markdown skill files) by uploading their contents. Each file is parsed for its frontmatter, stored under the skills cache directory using its declared name, and registered with the running instance immediately.",
        operationId: "skill.upload",
        responses: {
          200: {
            description: "Upload result",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    installed: z.array(z.string()),
                    skipped: z.array(
                      z.object({
                        filename: z.string(),
                        reason: z.string(),
                      }),
                    ),
                  }),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "json",
        z.object({
          files: z
            .array(
              z.object({
                filename: z.string().describe("Original filename (used for diagnostics)"),
                content: z.string().describe("Raw markdown content of the SKILL.md file"),
                // Optional sibling files from the same skill folder (scripts,
                // references, examples). Each `path` is relative to the skill
                // root and may contain forward-slashes for nested dirs.
                // `encoding` chooses how `content` is decoded:
                //   - "text"   → written verbatim as UTF-8
                //   - "base64" → decoded to bytes (for binary assets)
                assets: z
                  .array(
                    z.object({
                      path: z.string(),
                      content: z.string(),
                      encoding: z.enum(["text", "base64"]).default("text"),
                    }),
                  )
                  .optional(),
              }),
            )
            .min(1, "At least one file is required"),
        }),
      ),
      async (c) => {
        const { files } = c.req.valid("json")
        const cache = Discovery.dir()
        const installed: string[] = []
        const skipped: Array<{ filename: string; reason: string }> = []
        const { mkdir } = await import("fs/promises")
        const { rmSync } = await import("fs")

        // Reject paths that try to escape the skill dir via "..", absolute
        // paths, or NTFS drive letters / backslashes. Returns the normalised
        // forward-slash path on success; undefined on rejection.
        const sanitizeAssetPath = (raw: string): string | undefined => {
          if (!raw) return undefined
          if (raw.includes("\0")) return undefined
          // Normalize to forward slashes so a single check covers Windows
          // backslash separators too. Strip any leading slashes after that.
          let p = raw.replace(/\\/g, "/").replace(/^\/+/, "")
          // Reject Windows-style drive letters like "C:/foo".
          if (/^[a-zA-Z]:\//.test(p)) return undefined
          // Walk segments and reject any "..".
          const parts: string[] = []
          for (const seg of p.split("/")) {
            if (!seg || seg === ".") continue
            if (seg === "..") return undefined
            parts.push(seg)
          }
          if (parts.length === 0) return undefined
          // Don't let an asset overwrite the canonical SKILL.md.
          if (parts.length === 1 && parts[0].toLowerCase() === "skill.md") return undefined
          return parts.join("/")
        }

        for (const f of files) {
          // Persist the upload to a temp file inside the cache root so we can
          // re-use ConfigMarkdown.parse + Skill.addFile (which expect a real
          // filesystem path).
          const tmpPath = `${cache}/.upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.md`
          await mkdir(cache, { recursive: true })
          await Bun.write(tmpPath, f.content)

          const name = await Skill.addFile(tmpPath).catch((err) => {
            skipped.push({ filename: f.filename, reason: err instanceof Error ? err.message : String(err) })
            return undefined
          })

          // Always remove the temp file — the final canonical location is below.
          try {
            rmSync(tmpPath)
          } catch {}

          if (!name) {
            if (!skipped.find((x) => x.filename === f.filename)) {
              skipped.push({
                filename: f.filename,
                reason: "Missing or invalid skill frontmatter (need at least a `name` and `description`).",
              })
            }
            continue
          }

          // Move the file into its canonical cache directory so that subsequent
          // restarts pick it up automatically through the regular discovery glob.
          const skillDir = `${cache}/${name}`
          await mkdir(skillDir, { recursive: true })
          const finalPath = `${skillDir}/SKILL.md`
          await Bun.write(finalPath, f.content)

          // Persist any sibling assets the client uploaded alongside this
          // SKILL.md. Path traversal attempts are dropped silently and
          // counted in the skipped list so the operator notices.
          for (const a of f.assets ?? []) {
            const safe = sanitizeAssetPath(a.path)
            if (!safe) {
              skipped.push({ filename: `${f.filename}:${a.path}`, reason: "asset path rejected (traversal or invalid)" })
              continue
            }
            const target = `${skillDir}/${safe}`
            const targetDir = target.slice(0, target.lastIndexOf("/"))
            try {
              await mkdir(targetDir, { recursive: true })
              if (a.encoding === "base64") {
                await Bun.write(target, Buffer.from(a.content, "base64"))
              } else {
                await Bun.write(target, a.content)
              }
            } catch (err) {
              skipped.push({
                filename: `${f.filename}:${a.path}`,
                reason: `asset write failed: ${err instanceof Error ? err.message : String(err)}`,
              })
            }
          }

          // Re-register with the canonical path so the cached entry's `location`
          // points at the persistent file rather than the temp upload.
          await Skill.addFile(finalPath).catch(() => undefined)
          installed.push(name)
        }

        return c.json({ installed, skipped })
      },
    ),
)
