import z from "zod"
import { Tool } from "./tool"
import DESCRIPTION from "./vortex_scan.txt"
import { Request } from "../session/request"
import * as HarImport from "../har/import"
import { defaultRegistry, observed, type Header, type Transaction } from "@hivehack-io/vortex"

// Host adapter for the Vortex deterministic rule layer: map HiveHack's captured
// request table into Vortex Transactions, run the baseline registry, and expose
// the signals. No network, no LLM — this is the 2.0 "signals before agents" lane.

interface Parsed {
  method: string
  target: string
  headers: Header[]
  body?: string
  host?: string
}

function parseRaw(raw: string | undefined, method: string, path: string): Parsed {
  const text = raw ?? ""
  const split = text.search(/\r?\n\r?\n/)
  const head = split === -1 ? text : text.slice(0, split)
  const body = split === -1 ? undefined : text.slice(split + (text.slice(split).startsWith("\r\n") ? 4 : 2))
  const lines = head.split(/\r?\n/)
  const parts = (lines[0] ?? "").split(/\s+/)
  const headers: Header[] = []
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(":")
    if (colon < 1) continue
    headers.push({ name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() })
  }
  return {
    method: parts[0] || method,
    target: parts[1] || path,
    headers,
    body,
    host: headers.find((h) => h.name.toLowerCase() === "host")?.value,
  }
}

function transactions(sessionID: string): Transaction[] {
  return Request.get(sessionID).map((r) => {
    const p = parseRaw(r.raw_request, r.method, r.normalized_path)
    let host = p.host
    if (!host) {
      try {
        host = new URL(r.normalized_path).hostname
      } catch {
        host = "unknown"
      }
    }
    const url = p.target.startsWith("http") ? p.target : `https://${host}${p.target}`
    return {
      id: r.id,
      session: sessionID,
      source: "proxy",
      host,
      request: { method: p.method, url, headers: p.headers, body: p.body },
      response: r.response_status
        ? {
            status: r.response_status,
            headers: Object.entries(r.response_headers ?? {}).map(([name, value]) => ({ name, value })),
            body: r.processed_response,
          }
        : undefined,
    }
  })
}

const Parameters = z.object({
  limit: z.number().int().positive().max(500).optional().describe("Max signals to return (default 40)"),
  severity_min: z.enum(["info", "low", "medium", "high", "critical"]).optional().describe("Only return signals at or above this severity"),
  category: z.string().optional().describe("Only return signals in this category"),
  include_technology: z.boolean().optional().describe("Include observational technology fingerprints (default false)"),
  har_path: z.string().optional().describe("Also scan a local HAR file (browser/Burp/Caido export), no import needed"),
  har_host: z.string().optional().describe("Only scan HAR entries whose host contains this substring"),
  har_include: z.string().optional().describe("Only scan HAR entries whose URL contains this substring"),
  har_assets: z.boolean().optional().describe("Include static assets (css/images/fonts/media) from HAR; default false"),
  har_limit: z.number().int().positive().max(5000).optional().describe("Max HAR entries to scan (default 500)"),
})

interface ScanMeta {
  signals?: number
  transactions?: number
}

const RANK = ["info", "low", "medium", "high", "critical"]

export const VortexScanTool = Tool.define<typeof Parameters, ScanMeta>("vortex_scan", {
  description: DESCRIPTION,
  parameters: Parameters,
  async execute(params, ctx) {
    const captured = transactions(ctx.sessionID)
    const imported = params.har_path
      ? HarImport.filter(await HarImport.loadFile(params.har_path), {
          sessionID: ctx.sessionID,
          host: params.har_host,
          include: params.har_include,
          assets: params.har_assets,
          limit: params.har_limit,
        })
      : []
    const txs = [...captured, ...imported]
    const corpus = observed(txs)
    if (corpus.length === 0) {
      return {
        title: "vortex_scan — no traffic",
        output:
          "No captured request/response pairs in this session or the supplied HAR. Capture traffic (HackBrowser / proxy / har_import) or pass har_path before running a scan.",
        metadata: { signals: 0, transactions: txs.length },
      }
    }

    const signals = defaultRegistry().analyze(corpus)
    const min = params.severity_min ? RANK.indexOf(params.severity_min) : -1
    const filtered = signals
      .filter((s) => params.include_technology || s.category !== "technology")
      .filter((s) => min === -1 || RANK.indexOf(s.severity) >= min)
      .filter((s) => !params.category || s.category === params.category)
      .sort((a, b) => RANK.indexOf(b.severity) - RANK.indexOf(a.severity))
    const limit = params.limit ?? 40
    const lines = [
      `scanned ${corpus.length} observed transactions (session=${captured.length}${params.har_path ? `, har=${imported.length}` : ""}) — ${signals.length} signals, showing ${Math.min(limit, filtered.length)}`,
      ...filtered
        .slice(0, limit)
        .map(
          (s) =>
            `[${s.severity}] ${s.ruleId} | ${s.category} | ${s.title} | tx=${s.transactionId}${s.evidence ? ` | ${s.evidence.slice(0, 300)}` : ""}`,
        ),
    ]
    return {
      title: `vortex_scan — ${signals.length} signals`,
      output: lines.join("\n"),
      metadata: { signals: signals.length, transactions: txs.length },
    }
  },
})
