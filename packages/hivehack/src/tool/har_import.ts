import z from "zod"
import { Tool } from "./tool"
import DESCRIPTION from "./har_import.txt"
import * as HarImport from "../har/import"

const Parameters = z.object({
  har_path: z.string().describe("Path to a local HAR file (browser DevTools / Burp / Caido export)"),
  dry_run: z.boolean().optional().describe("Parse and preview only — write nothing (default false)"),
  host: z.string().optional().describe("Only import entries whose host contains this substring"),
  include: z.string().optional().describe("Only import entries whose URL contains this substring"),
  har_assets: z.boolean().optional().describe("Include static noise assets (css/images/fonts/media); default false"),
  limit: z.number().int().positive().max(5000).optional().describe("Max entries to import (default 500)"),
  role: z.string().optional().describe("Tag imported traffic with this role/credential for cross-role IDOR/BFLA comparison"),
  preview: z.number().int().min(0).max(50).optional().describe("Number of preview rows to return (default 8)"),
})

interface ImportMeta {
  imported?: number
  dryRun?: boolean
}

export const HarImportTool = Tool.define<typeof Parameters, ImportMeta>("har_import", {
  description: DESCRIPTION,
  parameters: Parameters,
  async execute(params, ctx) {
    const txs = await HarImport.loadFile(params.har_path)
    const result = await HarImport.run(txs, {
      sessionID: ctx.sessionID,
      host: params.host,
      include: params.include,
      assets: params.har_assets,
      role: params.role,
      limit: params.limit,
      dryRun: params.dry_run,
      preview: params.preview,
    })
    const lines = [
      `${result.dryRun ? "dry-run (nothing written)" : "import complete"} — ${result.imported}/${result.filtered} of ${result.total} HAR entries`,
      `duplicates=${result.duplicates} invalid=${result.invalid} errors=${result.errors.length} session=${result.sessionID}`,
      `hosts: ${Object.entries(result.hosts)
        .sort((a, b) => b[1] - a[1])
        .map(([host, count]) => `${host}(${count})`)
        .join(", ") || "none"}`,
      ...result.preview.map(
        (e) => `  ${e.method} ${e.status} ${e.size}B ${e.url}${e.contentType ? ` [${e.contentType}]` : ""}`,
      ),
      ...result.errors.slice(0, 5).map((e) => `  error: ${e}`),
    ]
    if (!result.dryRun && result.imported > 0) {
      lines.push(
        "next: run vortex_scan for deterministic signals, http_replay for verified proofs, or select these rows in the PROXY page for batch agent analysis.",
      )
    }
    return {
      title: `har_import — ${result.imported} imported`,
      output: lines.join("\n"),
      metadata: { imported: result.imported, dryRun: result.dryRun },
    }
  },
})
