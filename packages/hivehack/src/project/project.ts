import z from "zod"
import { Filesystem } from "../util/filesystem"
import path from "path"
import fs from "fs/promises"
import { Database, eq } from "../storage/db"
import { ProjectTable } from "./project.sql"
import { SessionTable } from "../session/session.sql"
import { PermissionTable } from "../session/session.sql"
import { Log } from "../util/log"
import { Flag } from "@/flag/flag"
import { work } from "../util/queue"
import { fn } from "@hivehack-io/util/fn"
import { BusEvent } from "@/bus/bus-event"
import { iife } from "@/util/iife"
import { GlobalBus } from "@/bus/global"
import { existsSync, mkdirSync } from "fs"
import { git } from "../util/git"
import { Global } from "../global"
import { Instance } from "./instance"

export namespace Project {
  const log = Log.create({ service: "project" })

  // Project IDs are 6 lower-case alphanumeric characters: digits + a-z.
  // The on-disk folder under Global.Path.projects (for projects we create) is
  // named with this ID, and it doubles as the canonical primary key.
  const ID_RE = /^[a-z0-9]{6}$/
  const ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789"

  export function isValidID(id: string | undefined | null): id is string {
    return typeof id === "string" && ID_RE.test(id)
  }

  function randomID(): string {
    let id = ""
    for (let i = 0; i < 6; i++) {
      id += ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)]
    }
    return id
  }

  function owned(dir: string) {
    const root = path.resolve(Global.Path.projects)
    const target = path.resolve(dir)
    const rel = path.relative(root, target)
    return rel === "" || (!!rel && !rel.startsWith("..") && !path.isAbsolute(rel))
  }

  // A project folder is HiveHack-managed (and therefore safe to delete with
  // the project) when it lives under the current projects root, OR when the
  // folder is named after the auto-generated 6-char project id. The latter
  // covers projects created under a PREVIOUS projects root: after the user
  // moves the projects directory (Settings → General), owned() alone would
  // consider legacy folders "external" and orphan them on disk.
  function managed(dir: string, id: string) {
    if (owned(dir)) return true
    if (!isValidID(id)) return false
    return path.basename(path.resolve(dir)).toLowerCase() === id.toLowerCase()
  }

  /** True when any project row references `dir` as its worktree or sandbox. */
  export function knowsDirectory(dir: string) {
    const norm = (s: string) =>
      process.platform === "win32" ? path.resolve(s).toLowerCase() : path.resolve(s)
    const target = norm(dir)
    return Database.use((db) => db.select().from(ProjectTable).all()).some(
      (row) => norm(row.worktree) === target || row.sandboxes.some((s) => norm(s) === target),
    )
  }

  export function defaultDirectory() {
    return Global.Path.defaultProject
  }

  function ensureDefault() {
    const dir = defaultDirectory()
    mkdirSync(dir, { recursive: true })
    const now = Date.now()
    const row = Database.use((db) => db.select().from(ProjectTable).where(eq(ProjectTable.id, "global")).get())
    if (!row) {
      Database.use((db) =>
        db
          .insert(ProjectTable)
          .values({
            id: "global",
            worktree: dir,
            vcs: null,
            name: "默认项目",
            icon_url: null,
            icon_color: null,
            time_created: now,
            time_updated: now,
            time_initialized: null,
            sandboxes: [],
            commands: null,
          })
          .run(),
      )
      return
    }
    if (row.worktree === dir && row.name === "默认项目") return
    Database.transaction((tx) => {
      tx
        .update(ProjectTable)
        .set({
          worktree: dir,
          name: "默认项目",
          time_updated: now,
        })
        .where(eq(ProjectTable.id, "global"))
        .run()
      tx.update(SessionTable).set({ directory: dir }).where(eq(SessionTable.project_id, "global")).run()
    })
  }

  /** Generate a 6-char random ID guaranteed unique against the current DB. */
  export function generateID(): string {
    for (let attempt = 0; attempt < 32; attempt++) {
      const id = randomID()
      const exists = Database.use((db) =>
        db.select({ id: ProjectTable.id }).from(ProjectTable).where(eq(ProjectTable.id, id)).get(),
      )
      if (!exists) return id
    }
    throw new Error("Failed to generate unique project ID after 32 attempts")
  }
  export const Info = z
    .object({
      id: z.string(),
      worktree: z.string(),
      vcs: z.literal("git").optional(),
      name: z.string().optional(),
      icon: z
        .object({
          url: z.string().optional(),
          override: z.string().optional(),
          color: z.string().optional(),
        })
        .optional(),
      commands: z
        .object({
          start: z.string().optional().describe("Startup script to run when creating a new workspace (worktree)"),
        })
        .optional(),
      time: z.object({
        created: z.number(),
        updated: z.number(),
        initialized: z.number().optional(),
      }),
      sandboxes: z.array(z.string()),
    })
    .meta({
      ref: "Project",
    })
  export type Info = z.infer<typeof Info>

  export const Event = {
    Updated: BusEvent.define("project.updated", Info),
    Removed: BusEvent.define("project.removed", z.object({ id: z.string() })),
  }

  type Row = typeof ProjectTable.$inferSelect

  export function fromRow(row: Row): Info {
    const icon =
      row.icon_url || row.icon_color
        ? { url: row.icon_url ?? undefined, color: row.icon_color ?? undefined }
        : undefined
    return {
      id: row.id,
      worktree: row.worktree,
      vcs: row.vcs ? Info.shape.vcs.parse(row.vcs) : undefined,
      name: row.name ?? undefined,
      icon,
      time: {
        created: row.time_created,
        updated: row.time_updated,
        initialized: row.time_initialized ?? undefined,
      },
      sandboxes: row.sandboxes,
      commands: row.commands ?? undefined,
    }
  }

  export async function fromDirectory(directory: string) {
    log.info("fromDirectory", { directory })

    // Run one-shot ID migration (idempotent) before any DB lookups so legacy
    // project rows are already on the new 6-char id format.
    migrateIDs()
    ensureDefault()

    // Step 1 — discover worktree/sandbox/vcs and read any cached id.
    type Discovery = {
      cachedID: string | undefined
      worktree: string
      sandbox: string
      vcs: Info["vcs"] | undefined
      dotgit: string | undefined
    }
    const discovery: Discovery = await iife<Promise<Discovery>>(async () => {
      const matches = Filesystem.up({ targets: [".git"], start: directory })
      const dotgit = await matches.next().then((x) => x.value)
      await matches.return()
      if (!dotgit) {
        // Non-git directory — no cache, no specific worktree. ID resolution
        // (step 2) will look up by `directory` in the DB so projects we
        // explicitly created via project.create still bind correctly.
        // Use the actual directory instead of "/" so that on Windows the
        // worktree doesn't resolve to the drive root (e.g. D:\) and the
        // permission boundary check in Instance.containsPath still works.
        return {
          cachedID: undefined,
          worktree: directory,
          sandbox: directory,
          vcs: Info.shape.vcs.parse(Flag.HIVEHACK_FAKE_VCS),
          dotgit: undefined,
        }
      }

      let sandbox = path.dirname(dotgit)
      const gitBinary = Bun.which("git")

      // Read .git/hivehack cache. Only honor it if it matches the new 6-char
      // format; legacy git-root-commit ids are intentionally ignored so the
      // post-migration ID assigned in DB takes precedence.
      const cachedRaw = await Bun.file(path.join(dotgit, "hivehack"))
        .text()
        .then((x) => x.trim())
        .catch(() => undefined)
      const cachedID = isValidID(cachedRaw) ? cachedRaw : undefined

      if (!gitBinary) {
        return {
          cachedID,
          worktree: sandbox,
          sandbox,
          vcs: Info.shape.vcs.parse(Flag.HIVEHACK_FAKE_VCS),
          dotgit,
        }
      }

      const top = await git(["rev-parse", "--show-toplevel"], { cwd: sandbox })
        .then(async (result) => path.resolve(sandbox, (await result.text()).trim()))
        .catch(() => undefined)
      if (top) sandbox = top

      const worktree = await git(["rev-parse", "--git-common-dir"], { cwd: sandbox })
        .then(async (result) => {
          const dirname = path.dirname((await result.text()).trim())
          if (dirname === ".") return sandbox
          return dirname
        })
        .catch(() => undefined)

      return {
        cachedID,
        sandbox,
        worktree: worktree ?? sandbox,
        vcs: top ? "git" : Info.shape.vcs.parse(Flag.HIVEHACK_FAKE_VCS),
        dotgit,
      }
    })

    // Step 2 — resolve project id. Order:
    //   a. Trust cached .git/hivehack id only if a row exists for it.
    //   b. Look up DB by the candidate worktree path (covers project.create
    //      pre-inserts and post-migration rows whose ids were rewritten).
    //   c. Generate a fresh 6-char id. For non-git directories with no DB
    //      record we fall back to "global" to keep the legacy pseudo-project
    //      semantics for ad-hoc directories.
    let id: string | undefined
    if (discovery.cachedID) {
      const exists = Database.use((db) =>
        db.select({ id: ProjectTable.id }).from(ProjectTable).where(eq(ProjectTable.id, discovery.cachedID!)).get(),
      )
      if (exists) id = discovery.cachedID
    }
    if (!id) {
      const candidate = discovery.dotgit ? discovery.worktree : directory
      const row = Database.use((db) =>
        db.select().from(ProjectTable).where(eq(ProjectTable.worktree, candidate)).get(),
      )
      if (row && isValidID(row.id)) {
        id = row.id
        // For non-git directories that match a real DB row, use the stored
        // worktree (the actual directory) instead of the "/" fallback.
        if (!discovery.dotgit) {
          discovery.worktree = row.worktree
          discovery.sandbox = row.worktree
        }
      }
    }
    if (!id) {
      id = discovery.dotgit ? generateID() : "global"
    }
    if (id === "global") {
      discovery.worktree = defaultDirectory()
      discovery.sandbox = defaultDirectory()
    }

    // Refresh .git/hivehack cache so subsequent runs use the resolved id.
    if (discovery.dotgit && id !== "global") {
      void Bun.file(path.join(discovery.dotgit, "hivehack")).write(id).catch(() => undefined)
    }

    const data = {
      id,
      worktree: discovery.worktree,
      sandbox: discovery.sandbox,
      vcs: discovery.vcs,
    }

    const row = Database.use((db) => db.select().from(ProjectTable).where(eq(ProjectTable.id, data.id)).get())
    const existing = await iife(async () => {
      if (row) return fromRow(row)
      const fresh: Info = {
        id: data.id,
        worktree: data.worktree,
        vcs: data.vcs as Info["vcs"],
        sandboxes: [],
        time: {
          created: Date.now(),
          updated: Date.now(),
        },
      }
      if (data.id !== "global") {
        await migrateFromGlobal(data.id, data.worktree)
      }
      return fresh
    })

    if (Flag.HIVEHACK_EXPERIMENTAL_ICON_DISCOVERY) discover(existing)

    const result: Info = {
      ...existing,
      worktree: data.worktree,
      vcs: data.vcs as Info["vcs"],
      time: {
        ...existing.time,
        updated: Date.now(),
      },
    }
    if (data.sandbox !== result.worktree && !result.sandboxes.includes(data.sandbox))
      result.sandboxes.push(data.sandbox)
    result.sandboxes = result.sandboxes.filter((x) => existsSync(x))
    const insert = {
      id: result.id,
      worktree: result.worktree,
      vcs: result.vcs ?? null,
      name: result.name,
      icon_url: result.icon?.url,
      icon_color: result.icon?.color,
      time_created: result.time.created,
      time_updated: result.time.updated,
      time_initialized: result.time.initialized,
      sandboxes: result.sandboxes,
      commands: result.commands,
    }
    const updateSet = {
      worktree: result.worktree,
      vcs: result.vcs ?? null,
      name: result.name,
      icon_url: result.icon?.url,
      icon_color: result.icon?.color,
      time_updated: result.time.updated,
      time_initialized: result.time.initialized,
      sandboxes: result.sandboxes,
      commands: result.commands,
    }
    Database.use((db) =>
      db.insert(ProjectTable).values(insert).onConflictDoUpdate({ target: ProjectTable.id, set: updateSet }).run(),
    )
    GlobalBus.emit("event", {
      payload: {
        type: Event.Updated.type,
        properties: result,
      },
    })
    return { project: result, sandbox: data.sandbox }
  }

  export async function discover(input: Info) {
    if (input.vcs !== "git") return
    if (input.icon?.override) return
    if (input.icon?.url) return
    const glob = new Bun.Glob("**/{favicon}.{ico,png,svg,jpg,jpeg,webp}")
    const matches = await Array.fromAsync(
      glob.scan({
        cwd: input.worktree,
        absolute: true,
        onlyFiles: true,
        followSymlinks: false,
        dot: false,
      }),
    )
    const shortest = matches.sort((a, b) => a.length - b.length)[0]
    if (!shortest) return
    const file = Bun.file(shortest)
    const buffer = await file.arrayBuffer()
    const base64 = Buffer.from(buffer).toString("base64")
    const mime = file.type || "image/png"
    const url = `data:${mime};base64,${base64}`
    await update({
      projectID: input.id,
      icon: {
        url,
      },
    })
    return
  }

  async function migrateFromGlobal(id: string, worktree: string) {
    const row = Database.use((db) => db.select().from(ProjectTable).where(eq(ProjectTable.id, "global")).get())
    if (!row) return

    const sessions = Database.use((db) =>
      db.select().from(SessionTable).where(eq(SessionTable.project_id, "global")).all(),
    )
    if (sessions.length === 0) return

    log.info("migrating sessions from global", { newProjectID: id, worktree, count: sessions.length })

    await work(10, sessions, async (row) => {
      // Skip sessions that belong to a different directory
      if (row.directory && row.directory !== worktree) return

      log.info("migrating session", { sessionID: row.id, from: "global", to: id })
      Database.use((db) => db.update(SessionTable).set({ project_id: id }).where(eq(SessionTable.id, row.id)).run())
    }).catch((error) => {
      log.error("failed to migrate sessions from global to project", { error, projectId: id })
    })
  }

  export function setInitialized(id: string) {
    Database.use((db) =>
      db
        .update(ProjectTable)
        .set({
          time_initialized: Date.now(),
        })
        .where(eq(ProjectTable.id, id))
        .run(),
    )
  }

  /**
   * One-shot migration: rewrite any project IDs that don't match the new
   * 6-char `[a-z0-9]{6}` format to fresh random IDs, propagating the change
   * across all FK references (sessions + permissions). Idempotent and safe to
   * run on every startup. The pseudo-project "global" is preserved as-is.
   */
  let migrated = false
  export function migrateIDs() {
    if (migrated) return
    migrated = true
    const rows = Database.use((db) => db.select().from(ProjectTable).all())
    const targets = rows.filter((r) => r.id !== "global" && !isValidID(r.id))
    if (targets.length === 0) return
    log.info("migrating project ids to new format", { count: targets.length })
    Database.transaction((tx) => {
      for (const row of targets) {
        const newID = generateID()
        // Use raw drizzle-orm helpers via the namespace re-export
        tx.insert(ProjectTable)
          .values({ ...row, id: newID })
          .run()
        tx.update(SessionTable).set({ project_id: newID }).where(eq(SessionTable.project_id, row.id)).run()
        tx.update(PermissionTable).set({ project_id: newID }).where(eq(PermissionTable.project_id, row.id)).run()
        tx.delete(ProjectTable).where(eq(ProjectTable.id, row.id)).run()
        log.info("migrated project id", { from: row.id, to: newID, worktree: row.worktree })
      }
    })
  }

  /**
   * Create a new project. When `input.directory` is provided the project is
   * created at that absolute path; otherwise an auto-generated 6-char ID
   * folder is created under Global.Path.projects/<id>/.
   */
  export async function create(input: { name: string; directory?: string }) {
    migrateIDs()
    const safe = input.name.trim()
    if (!safe) throw new Error("Project name required")
    await fs.mkdir(Global.Path.projects, { recursive: true })
    const id = generateID()
    const directory = input.directory?.trim()
      ? path.resolve(input.directory.trim())
      : path.join(Global.Path.projects, id)
    await fs.mkdir(directory, { recursive: true })
    const now = Date.now()
    Database.use((db) =>
      db
        .insert(ProjectTable)
        .values({
          id,
          worktree: directory,
          vcs: null,
          name: safe,
          icon_url: null,
          icon_color: null,
          time_created: now,
          time_updated: now,
          time_initialized: null,
          sandboxes: [],
          commands: null,
        })
        .run(),
    )
    const info: Info = {
      id,
      worktree: directory,
      name: safe,
      sandboxes: [],
      time: { created: now, updated: now },
    }
    GlobalBus.emit("event", { payload: { type: Event.Updated.type, properties: info } })
    return { id, directory, name: safe }
  }

  export function list() {
    migrateIDs()
    ensureDefault()
    return Database.use((db) =>
      db
        .select()
        .from(ProjectTable)
        .all()
        .map((row) => fromRow(row)),
    )
  }

  export function get(id: string): Info | undefined {
    const row = Database.use((db) => db.select().from(ProjectTable).where(eq(ProjectTable.id, id)).get())
    if (!row) return undefined
    return fromRow(row)
  }

  export const update = fn(
    z.object({
      projectID: z.string(),
      name: z.string().optional(),
      icon: Info.shape.icon.optional(),
      commands: Info.shape.commands.optional(),
    }),
    async (input) => {
      const result = Database.use((db) =>
        db
          .update(ProjectTable)
          .set({
            name: input.name,
            icon_url: input.icon?.url,
            icon_color: input.icon?.color,
            commands: input.commands,
            time_updated: Date.now(),
          })
          .where(eq(ProjectTable.id, input.projectID))
          .returning()
          .get(),
      )
      if (!result) throw new Error(`Project not found: ${input.projectID}`)
      const data = fromRow(result)
      GlobalBus.emit("event", {
        payload: {
          type: Event.Updated.type,
          properties: data,
        },
      })
      return data
    },
  )

  export async function remove(id: string) {
    if (id === "global") throw new Error("Cannot delete the global project")
    const row = Database.use((db) => db.select().from(ProjectTable).where(eq(ProjectTable.id, id)).get())
    if (!row) throw new Error(`Project not found: ${id}`)

    // Dispose every Instance rooted in this project (worktree + sandboxes)
    // BEFORE touching the filesystem. Instance.state owns the per-directory
    // DB connection, file watchers, and other per-project resources;
    // without disposal Windows keeps EBUSY-level locks on the worktree
    // forever and the rm() loop below is doomed. We catch and log so a
    // partial dispose doesn't block the fs.rm retry path.
    const targets = [row.worktree, ...row.sandboxes]
    for (const dir of targets) {
      await Instance.provide({
        directory: dir,
        async fn() {
          await Instance.dispose()
        },
      }).catch((err) => {
        log.warn("instance dispose before project remove failed", {
          id,
          directory: dir,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }

    const removeDir = row.worktree
    const fsManaged = managed(removeDir, id)

    // Remove the project + permission rows immediately so
    // Instance.knowsDirectory() returns false and stray poller requests no
    // longer resurrect the instance / mkdirSync a ghost folder. Foreign keys
    // are disabled for this synchronous block only: deleting the project row
    // with cascade ON would pull in every session/message/part row right here
    // and block the sidecar's event loop for seconds on large projects. The
    // orphaned session rows are purged in chunks in the background below.
    const client = Database.Client().$client
    client.run("PRAGMA foreign_keys = OFF")
    try {
      client.run("DELETE FROM permission WHERE project_id = ?", [id])
      client.run("DELETE FROM project WHERE id = ?", [id])
    } finally {
      client.run("PRAGMA foreign_keys = ON")
    }

    GlobalBus.emit("event", { payload: { type: Event.Removed.type, properties: { id } } })

    // Session-data + filesystem cleanup runs in the BACKGROUND so the HTTP
    // request returns immediately. Deleting a large project's sessions
    // (cascading to messages/parts/requests/blackboard) synchronously froze
    // the whole app, so the purge is chunked (see purgeSessions) to keep the
    // event loop free between batches.
    void iife(async () => {
      await wait(1000)
      await purgeSessions(id)
      if (fsManaged && existsSync(removeDir)) {
        try {
          await fs.rm(removeDir, {
            recursive: true,
            force: true,
            maxRetries: 10,
            retryDelay: 500,
          })
          log.info("removed project directory", { id, worktree: removeDir })
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          log.error("failed to remove project directory in background", { id, worktree: removeDir, error: message })
        }
      }
    }).catch((err) => {
      log.error("project cleanup in background failed", {
        id,
        error: err instanceof Error ? err.message : String(err),
      })
    })

    log.info("deleted project", { id, worktree: row.worktree, fsManaged })
    return fromRow(row)
  }

  // Delete a project's orphaned session rows (and, via FK cascade, their
  // messages/parts/requests/blackboard/etc.) in fixed-size chunks, yielding to
  // the event loop between chunks. A single `DELETE FROM session WHERE
  // project_id = ?` with foreign_keys=ON cascades into hundreds of thousands
  // of rows for a project with many conversations and blocks the sidecar long
  // enough to freeze the app. Chunking keeps each synchronous delete small so
  // pending HTTP/SSE requests stay responsive.
  async function purgeSessions(id: string) {
    const client = Database.Client().$client
    const CHUNK = 200
    const stmt = client.prepare(
      `DELETE FROM session WHERE id IN (SELECT id FROM session WHERE project_id = ? LIMIT ?)`,
    )
    let total = 0
    while (true) {
      const count = stmt.run(id, CHUNK).changes
      total += count
      if (count === 0) break
      await wait(0)
    }
    if (total > 0) log.info("purged session rows for deleted project", { id, sessions: total })
  }

  function wait(ms: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, ms))
  }

  export async function sandboxes(id: string) {
    const row = Database.use((db) => db.select().from(ProjectTable).where(eq(ProjectTable.id, id)).get())
    if (!row) return []
    const data = fromRow(row)
    const valid: string[] = []
    for (const dir of data.sandboxes) {
      const stat = await Bun.file(dir)
        .stat()
        .catch(() => undefined)
      if (stat?.isDirectory()) valid.push(dir)
    }
    return valid
  }

  export async function addSandbox(id: string, directory: string) {
    const row = Database.use((db) => db.select().from(ProjectTable).where(eq(ProjectTable.id, id)).get())
    if (!row) throw new Error(`Project not found: ${id}`)
    const sandboxes = [...row.sandboxes]
    if (!sandboxes.includes(directory)) sandboxes.push(directory)
    const result = Database.use((db) =>
      db
        .update(ProjectTable)
        .set({ sandboxes, time_updated: Date.now() })
        .where(eq(ProjectTable.id, id))
        .returning()
        .get(),
    )
    if (!result) throw new Error(`Project not found: ${id}`)
    const data = fromRow(result)
    GlobalBus.emit("event", {
      payload: {
        type: Event.Updated.type,
        properties: data,
      },
    })
    return data
  }

  export async function removeSandbox(id: string, directory: string) {
    const row = Database.use((db) => db.select().from(ProjectTable).where(eq(ProjectTable.id, id)).get())
    if (!row) throw new Error(`Project not found: ${id}`)
    const sandboxes = row.sandboxes.filter((s) => s !== directory)
    const result = Database.use((db) =>
      db
        .update(ProjectTable)
        .set({ sandboxes, time_updated: Date.now() })
        .where(eq(ProjectTable.id, id))
        .returning()
        .get(),
    )
    if (!result) throw new Error(`Project not found: ${id}`)
    const data = fromRow(result)
    GlobalBus.emit("event", {
      payload: {
        type: Event.Updated.type,
        properties: data,
      },
    })
    return data
  }
}
