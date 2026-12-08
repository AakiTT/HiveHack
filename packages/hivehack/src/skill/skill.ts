import z from "zod"
import path from "path"
import os from "os"
import { Config } from "../config/config"
import { Instance } from "../project/instance"
import { NamedError } from "@hivehack-io/util/error"
import { ConfigMarkdown } from "../config/markdown"
import { Log } from "../util/log"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"
import { Flag } from "@/flag/flag"
import { Bus } from "@/bus"
import { Session } from "@/session"
import { Discovery } from "./discovery"
import { SkillSigning } from "./signing"

export namespace Skill {
  const log = Log.create({ service: "skill" })
  const VERIFY_SKILLS = process.env.HIVEHACK_VERIFY_SKILLS === "1"
  export const Info = z.object({
    name: z.string(),
    description: z.string(),
    location: z.string(),
    content: z.string(),
    // Signing & verification
    version: z.string().optional(),
    author: z.string().optional(),
    tags: z.array(z.string()).optional(),
    sha256: z.string().optional(),
    signature: z.string().optional(),
    signed_by: z.string().optional(),
    verified: z.enum(["official", "community", "unverified", "tampered"]).optional(),
    // Origin: "builtin" = project / installed library skills,
    //         "external" = user-imported, downloaded from URL, or pulled from
    //         external agent dirs (.claude/skills, .agents/skills, etc.).
    source: z.enum(["builtin", "external"]).optional(),
    // Categorization
    category: z.string().optional(),
    owasp_id: z.string().optional(),
    // Kill chain & tech stack
    tech_stack: z.array(z.string()).optional(),
    cwe_ids: z.array(z.string()).optional(),
    chains_with: z.array(z.string()).optional(),
    prerequisites: z.array(z.string()).optional(),
    severity_boost: z.record(z.string(), z.string()).optional(),
  })
  export type Info = z.infer<typeof Info>

  export const InvalidError = NamedError.create(
    "SkillInvalidError",
    z.object({
      path: z.string(),
      message: z.string().optional(),
      issues: z.custom<z.core.$ZodIssue[]>().optional(),
    }),
  )

  export const NameMismatchError = NamedError.create(
    "SkillNameMismatchError",
    z.object({
      path: z.string(),
      expected: z.string(),
      actual: z.string(),
    }),
  )

  // External skill directories to search for (project-level and global)
  // These follow the directory layout used by Claude Code and other agents.
  const EXTERNAL_DIRS = [".claude", ".agents"]
  const EXTERNAL_SKILL_GLOB = new Bun.Glob("skills/**/SKILL.md")

  const HIVEHACK_SKILL_GLOB = new Bun.Glob("{skill,skills}/**/SKILL.md")
  const SKILL_GLOB = new Bun.Glob("**/SKILL.md")

  export type Source = "builtin" | "external"

  // Parse a single SKILL.md file at `match` into an Info entry.
  // Returns "tampered" when integrity check fails, undefined when the file is invalid.
  async function parseFile(match: string, source: Source = "builtin"): Promise<Info | "tampered" | undefined> {
    const md = await ConfigMarkdown.parse(match).catch((err) => {
      const message = ConfigMarkdown.FrontmatterError.isInstance(err)
        ? err.data.message
        : `Failed to parse skill ${match}`
      Bus.publish(Session.Event.Error, { error: new NamedError.Unknown({ message }).toObject() })
      log.error("failed to load skill", { skill: match, err })
      return undefined
    })
    if (!md) return undefined

    const parsed = Info.pick({ name: true, description: true }).safeParse(md.data)
    if (!parsed.success) return undefined

    const raw = md.data as Record<string, unknown>
    const verified = VERIFY_SKILLS
      ? await SkillSigning.verify({
          content: await Bun.file(match).text(),
          sha256: typeof raw.sha256 === "string" ? raw.sha256 : undefined,
          signature: typeof raw.signature === "string" ? raw.signature : undefined,
          signed_by: typeof raw.signed_by === "string" ? raw.signed_by : undefined,
        })
      : "unverified"

    // Skills with a stale sha256/signature still load, but are downgraded to
    // "unverified" so the UI can flag them. Previously these were dropped, which
    // caused the entire local skill library to disappear from the menu whenever
    // any SKILL.md was edited after signing.
    const effectiveVerified = verified === "tampered" ? "unverified" : verified
    if (verified === "tampered") {
      log.warn("skill integrity check failed (loading as unverified)", {
        name: parsed.data.name,
        path: match,
      })
    }

    const toStringArray = (v: unknown): string[] | undefined =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined

    return {
      name: parsed.data.name,
      description: parsed.data.description,
      location: match,
      content: md.content,
      source,
      verified: effectiveVerified,
      version: typeof raw.version === "string" ? raw.version : undefined,
      author: typeof raw.author === "string" ? raw.author : undefined,
      tags: toStringArray(raw.tags),
      sha256: typeof raw.sha256 === "string" ? raw.sha256 : undefined,
      signature: typeof raw.signature === "string" ? raw.signature : undefined,
      signed_by: typeof raw.signed_by === "string" ? raw.signed_by : undefined,
      category: typeof raw.category === "string" ? raw.category : undefined,
      owasp_id: typeof raw.owasp_id === "string" ? raw.owasp_id : undefined,
      tech_stack: toStringArray(raw.tech_stack),
      cwe_ids: toStringArray(raw.cwe_ids),
      chains_with: toStringArray(raw.chains_with),
      prerequisites: toStringArray(raw.prerequisites),
      severity_boost:
        typeof raw.severity_boost === "object" && raw.severity_boost !== null && !Array.isArray(raw.severity_boost)
          ? (raw.severity_boost as Record<string, string>)
          : undefined,
    }
  }

  // Inject (or replace) a skill by reading from a path on disk and registering it
  // into the cached state. Returns the loaded skill name, or undefined on failure.
  // Use this after writing a SKILL.md to disk so the change is immediately visible
  // without restarting the instance. Default source is "external" since this entry
  // point is used for user uploads and runtime imports.
  export async function addFile(match: string, source: Source = "external"): Promise<string | undefined> {
    const info = await parseFile(match, source)
    if (!info || info === "tampered") return undefined
    const cached = await state()
    if (cached.skills[info.name]) {
      log.warn("replacing existing skill", {
        name: info.name,
        existing: cached.skills[info.name].location,
        replacement: match,
      })
    }
    cached.skills[info.name] = info
    // Register the Discovery cache root (where uploads land) instead of the
    // skill's own subdirectory. A single root rule covers every uploaded skill;
    // adding per-skill dirs explodes the agent permission table (see state()).
    const root = Discovery.dir()
    if (!cached.dirs.includes(root)) cached.dirs.push(root)
    return info.name
  }

  export const state = Instance.state(async () => {
    const skills: Record<string, Info> = {}
    const dirs = new Set<string>()

    const addSkill = async (match: string, source: Source) => {
      const result = await parseFile(match, source)
      if (!result || result === "tampered") return
      // Duplicate skill names are common when multiple roots overlap (e.g. the
      // built-in library is also linked into ~/.claude/skills). Keep the trail
      // for debugging but don't pollute warn-level logs — at scale this was
      // generating 15k+ warnings per cold start.
      if (skills[result.name]) {
        log.debug("duplicate skill name", {
          name: result.name,
          existing: skills[result.name].location,
          duplicate: match,
        })
      }
      // NOTE: do NOT add path.dirname(match) here. Each scan root below records
      // itself in `dirs` once; the Agent permission layer expands a single
      // "<root>/**" allow rule from each. Adding every skill's parent directory
      // would generate thousands of redundant per-skill rules and stall the UI.
      skills[result.name] = result
    }

    // Collect every SKILL.md path first along with its origin tag, then parse in
    // parallel. parseFile does sha256 + Ed25519 work which is CPU-bound but
    // Promise.all-friendly, so this is dramatically faster than the serial loop
    // on large libraries.
    const collect = async (cwd: string, glob: Bun.Glob, opts?: { dot?: boolean }) => {
      const matches: string[] = []
      for await (const m of glob.scan({
        cwd,
        absolute: true,
        onlyFiles: true,
        followSymlinks: true,
        dot: opts?.dot,
      })) {
        matches.push(m)
      }
      return matches
    }

    // Use a Map so duplicate paths discovered through multiple roots collapse to
    // a single parse. "builtin" wins over "external" if both flag the same file
    // (project-owned skills should not look "external" just because a global
    // .claude/skills symlink points at them).
    const pending = new Map<string, Source>()
    const enqueue = (paths: string[], source: Source) => {
      for (const p of paths) {
        const existing = pending.get(p)
        if (existing === "builtin") continue
        pending.set(p, source)
      }
    }

    // External skill directories (.claude/skills/, .agents/skills/, etc.) -
    // skills coming from other agent ecosystems are treated as external.
    if (!Flag.HIVEHACK_DISABLE_EXTERNAL_SKILLS) {
      const scanExternalDir = async (root: string, scope: "global" | "project") => {
        try {
          const matches = await collect(root, EXTERNAL_SKILL_GLOB, { dot: true })
          if (matches.length) dirs.add(root)
          enqueue(matches, "external")
        } catch (error) {
          log.error(`failed to scan ${scope} skills`, { dir: root, error })
        }
      }
      for (const dir of EXTERNAL_DIRS) {
        const root = path.join(Global.Path.home, dir)
        if (!(await Filesystem.isDir(root))) continue
        await scanExternalDir(root, "global")
      }
      for await (const root of Filesystem.up({
        targets: EXTERNAL_DIRS,
        start: Instance.directory,
        stop: Instance.worktree,
      })) {
        await scanExternalDir(root, "project")
      }
    }

    // Scan .hivehack/skill/ directories — the project's own library, builtin.
    for (const dir of await Config.directories()) {
      const matches = await collect(dir, HIVEHACK_SKILL_GLOB)
      if (matches.length) dirs.add(dir)
      enqueue(matches, "builtin")
    }

    // Built-in skills: resolve .hivehack/ relative to this source file
    // so they're always found regardless of Instance.directory (web UI header).
    // Skip in test mode to preserve test isolation.
    if (!process.env.HIVEHACK_TEST_HOME) {
      const builtinRoot = path.resolve(import.meta.dir, "../../../..")
      const builtinDirs = [path.join(builtinRoot, ".hivehack"), ...(await Filesystem.findUp(".hivehack", process.cwd()))]
      for (const dir of new Set(builtinDirs)) {
        if (!(await Filesystem.isDir(dir))) continue
        const matches = await collect(dir, HIVEHACK_SKILL_GLOB)
        if (matches.length) dirs.add(dir)
        enqueue(matches, "builtin")
      }

      // Installed skills: XDG data dir (npm postinstall copies skills here)
      // This is the fallback for compiled binaries where import.meta.dir
      // resolves to bunfs and can't find skills on the filesystem.
      const installedDir = path.join(Global.Path.data, "skill")
      if (await Filesystem.isDir(installedDir)) {
        const matches = await collect(installedDir, SKILL_GLOB)
        if (matches.length) dirs.add(installedDir)
        enqueue(matches, "builtin")
      }

      // Local compiled binary sidecar directory skill fallback (e.g. resources/bin/skill)
      const binarySkillDir = path.join(path.dirname(process.execPath), "skill")
      if (await Filesystem.isDir(binarySkillDir)) {
        const matches = await collect(binarySkillDir, SKILL_GLOB)
        if (matches.length) dirs.add(binarySkillDir)
        enqueue(matches, "builtin")
      }

      // Electron packaged app: skills bundled into resources/skill/ and
      // exposed via HIVEHACK_RESOURCES_PATH set by packages/desktop/electron/sidecar.ts.
      const resourcesSkillDir = process.env.HIVEHACK_RESOURCES_PATH
        ? path.join(process.env.HIVEHACK_RESOURCES_PATH, "skill")
        : undefined
      if (resourcesSkillDir && (await Filesystem.isDir(resourcesSkillDir))) {
        const matches = await collect(resourcesSkillDir, SKILL_GLOB)
        if (matches.length) dirs.add(resourcesSkillDir)
        enqueue(matches, "builtin")
      }

      // Also support when resourcesSkillDir has skill bundled in resources/bin/skill
      const resourcesBinSkillDir = process.env.HIVEHACK_RESOURCES_PATH
        ? path.join(process.env.HIVEHACK_RESOURCES_PATH, "bin", "skill")
        : undefined
      if (resourcesBinSkillDir && (await Filesystem.isDir(resourcesBinSkillDir))) {
        const matches = await collect(resourcesBinSkillDir, SKILL_GLOB)
        if (matches.length) dirs.add(resourcesBinSkillDir)
        enqueue(matches, "builtin")
      }
    }

    // Additional skill paths from user config — these are user-curated, external.
    const config = await Config.get()
    for (const skillPath of config.skills?.paths ?? []) {
      const expanded = skillPath.startsWith("~/") ? path.join(os.homedir(), skillPath.slice(2)) : skillPath
      const resolved = path.isAbsolute(expanded) ? expanded : path.join(Instance.directory, expanded)
      if (!(await Filesystem.isDir(resolved))) {
        log.warn("skill path not found", { path: resolved })
        continue
      }
      const matches = await collect(resolved, SKILL_GLOB)
      if (matches.length) dirs.add(resolved)
      enqueue(matches, "external")
    }

    // Skills downloaded / imported into the cache (Discovery URLs + UI uploads).
    for (const url of config.skills?.urls ?? []) {
      const list = await Discovery.pull(url)
      for (const dir of list) {
        dirs.add(dir)
        enqueue(await collect(dir, SKILL_GLOB), "external")
      }
    }
    // The Discovery cache root also holds files dropped via /skill/upload.
    const discoveryRoot = Discovery.dir()
    if (await Filesystem.isDir(discoveryRoot)) {
      const matches = await collect(discoveryRoot, SKILL_GLOB)
      if (matches.length) dirs.add(discoveryRoot)
      enqueue(matches, "external")
    }

    const jobs = Array.from(pending)
    let cursor = 0
    const worker = async () => {
      while (cursor < jobs.length) {
        const item = jobs[cursor++]
        if (!item) return
        await addSkill(item[0], item[1])
      }
    }
    await Promise.all(Array.from({ length: Math.min(8, jobs.length) }, worker))

    return {
      skills,
      dirs: Array.from(dirs),
    }
  })

  export async function get(name: string) {
    return state().then((x) => x.skills[name])
  }

  export async function all() {
    return state().then((x) => Object.values(x.skills))
  }

  export async function dirs() {
    return state().then((x) => x.dirs)
  }

  // Lightweight directory discovery used by Agent permission init.
  // Scans the same roots as `state()` for SKILL.md files but skips frontmatter
  // parsing, sha256/Ed25519 verification and the in-memory skill map. This keeps
  // the cold-start path on `Agent.state()` to a fast filesystem walk instead of
  // a full skill index build (which dominated cold start at ~4.3s).
  export const dirsOnly = Instance.state(async () => {
    const dirs = new Set<string>()

    const scan = async (cwd: string, glob: Bun.Glob, opts?: { dot?: boolean }): Promise<boolean> => {
      for await (const _ of glob.scan({
        cwd,
        absolute: true,
        onlyFiles: true,
        followSymlinks: true,
        dot: opts?.dot,
      })) {
        return true
      }
      return false
    }

    if (!Flag.HIVEHACK_DISABLE_EXTERNAL_SKILLS) {
      const checkExternal = async (root: string) => {
        if (!(await Filesystem.isDir(root))) return
        if (await scan(root, EXTERNAL_SKILL_GLOB, { dot: true })) dirs.add(root)
      }
      for (const dir of EXTERNAL_DIRS) {
        await checkExternal(path.join(Global.Path.home, dir))
      }
      for await (const root of Filesystem.up({
        targets: EXTERNAL_DIRS,
        start: Instance.directory,
        stop: Instance.worktree,
      })) {
        await checkExternal(root)
      }
    }

    for (const dir of await Config.directories()) {
      if (await scan(dir, HIVEHACK_SKILL_GLOB)) dirs.add(dir)
    }

    if (!process.env.HIVEHACK_TEST_HOME) {
      const builtinRoot = path.resolve(import.meta.dir, "../../../..")
      const builtinDirs = [path.join(builtinRoot, ".hivehack"), ...(await Filesystem.findUp(".hivehack", process.cwd()))]
      for (const dir of new Set(builtinDirs)) {
        if (!(await Filesystem.isDir(dir))) continue
        if (await scan(dir, HIVEHACK_SKILL_GLOB)) dirs.add(dir)
      }
      const installedDir = path.join(Global.Path.data, "skill")
      if (await Filesystem.isDir(installedDir)) {
        if (await scan(installedDir, SKILL_GLOB)) dirs.add(installedDir)
      }

      // Electron packaged app: skills bundled into resources/skill/
      const resourcesSkillDir = process.env.HIVEHACK_RESOURCES_PATH
        ? path.join(process.env.HIVEHACK_RESOURCES_PATH, "skill")
        : undefined
      if (resourcesSkillDir && (await Filesystem.isDir(resourcesSkillDir))) {
        if (await scan(resourcesSkillDir, SKILL_GLOB)) dirs.add(resourcesSkillDir)
      }
    }

    const config = await Config.get()
    for (const skillPath of config.skills?.paths ?? []) {
      const expanded = skillPath.startsWith("~/") ? path.join(os.homedir(), skillPath.slice(2)) : skillPath
      const resolved = path.isAbsolute(expanded) ? expanded : path.join(Instance.directory, expanded)
      if (!(await Filesystem.isDir(resolved))) continue
      if (await scan(resolved, SKILL_GLOB)) dirs.add(resolved)
    }

    const discoveryRoot = Discovery.dir()
    if (await Filesystem.isDir(discoveryRoot)) dirs.add(discoveryRoot)

    return Array.from(dirs)
  })
}
