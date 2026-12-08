// Manual request replay ("Repeater"-style) for the proxy UI.
//
// Takes a (possibly user-edited) request derived from a captured row, sends it
// to the upstream verbatim, captures the response and returns it to the caller.
// Unlike the capture path this never feeds the agent — it's a raw send/inspect
// loop so the operator can tamper with a request and observe the effect.

import http from "http"
import https from "https"
import zlib from "zlib"
import { ProxyStore } from "./store"
import { Log } from "../util/log"

const log = Log.create({ service: "proxy.replay" })

const MAX_BODY_CAPTURE = 256 * 1024
const DEFAULT_TIMEOUT_MS = 30_000

// Headers the client must not control directly — they're recomputed from the
// actual body / connection so a stale captured value can't desync the wire.
const STRIP = new Set(["content-length", "connection", "proxy-connection", "transfer-encoding"])

export namespace ProxyReplay {
  export type Input = {
    scheme: "http" | "https"
    method: string
    host: string
    port: number
    path: string
    query?: string | null
    headers: Record<string, string>
    body?: string | null
    timeoutMs?: number
    /** When true, store the replayed transaction as a new traffic row. */
    persist?: boolean
  }

  export type Result = {
    status: number
    statusText: string
    headers: Record<string, string>
    body: string
    duration_ms: number
    request_body_size: number
    response_body_size: number
    truncated: boolean
    error: string | null
    sessionID?: string | null
  }

  function decompress(buf: Buffer, encoding: string | undefined): Buffer {
    if (!buf.length || !encoding) return buf
    const enc = encoding.toLowerCase()
    try {
      if (enc.includes("gzip")) return zlib.gunzipSync(buf)
      if (enc.includes("deflate")) return zlib.inflateSync(buf)
      if (enc.includes("br")) return zlib.brotliDecompressSync(buf)
    } catch (err) {
      log.warn("failed to decompress replay body", { encoding, error: String(err) })
    }
    return buf
  }

  export async function send(input: Input): Promise<Result> {
    const startedAt = Date.now()
    const bodyBuf = input.body ? Buffer.from(input.body, "utf-8") : Buffer.alloc(0)

    // Rebuild outbound headers: drop the ones we own, force a correct Host +
    // Content-Length so the upstream parses the (possibly edited) body cleanly.
    const headers: Record<string, string> = {}
    for (const [k, v] of Object.entries(input.headers)) {
      if (STRIP.has(k.toLowerCase())) continue
      headers[k] = v
    }
    const defaultPort = input.scheme === "https" ? 443 : 80
    headers["Host"] = input.port === defaultPort ? input.host : `${input.host}:${input.port}`
    if (bodyBuf.length || ["POST", "PUT", "PATCH", "DELETE"].includes(input.method.toUpperCase())) {
      headers["Content-Length"] = String(bodyBuf.length)
    }

    const requestor = input.scheme === "https" ? https.request : http.request
    const reqPath = `${input.path}${input.query ? "?" + input.query : ""}` || "/"

    return await new Promise<Result>((resolve) => {
      const respChunks: Buffer[] = []
      let respSize = 0
      let truncated = false

      const fail = (error: string): void => {
        const result: Result = {
          status: 0,
          statusText: "",
          headers: {},
          body: "",
          duration_ms: Date.now() - startedAt,
          request_body_size: bodyBuf.length,
          response_body_size: 0,
          truncated: false,
          error,
        }
        if (input.persist) persist(input, result)
        resolve(result)
      }

      const req = requestor(
        {
          host: input.host,
          port: input.port,
          method: input.method,
          path: reqPath,
          headers,
          rejectUnauthorized: false,
        },
        (res) => {
          res.on("data", (chunk: Buffer) => {
            if (truncated) return
            respSize += chunk.length
            if (respSize > MAX_BODY_CAPTURE) {
              respChunks.push(chunk.subarray(0, chunk.length - (respSize - MAX_BODY_CAPTURE)))
              truncated = true
              return
            }
            respChunks.push(chunk)
          })
          res.on("end", () => {
            const flat: Record<string, string> = {}
            for (const [k, v] of Object.entries(res.headers)) {
              if (v === undefined) continue
              flat[k] = Array.isArray(v) ? v.join(", ") : String(v)
            }
            const decoded = decompress(Buffer.concat(respChunks), flat["content-encoding"])
            if (flat["content-encoding"]) {
              delete flat["content-encoding"]
              if (flat["content-length"]) flat["content-length"] = String(decoded.length)
            }
            const result: Result = {
              status: res.statusCode ?? 0,
              statusText: res.statusMessage ?? "",
              headers: flat,
              body: decoded.toString("utf-8"),
              duration_ms: Date.now() - startedAt,
              request_body_size: bodyBuf.length,
              response_body_size: decoded.length,
              truncated,
              error: null,
            }
            if (input.persist) persist(input, result)
            resolve(result)
          })
          res.on("error", (err) => fail(String(err)))
        },
      )

      req.setTimeout(input.timeoutMs ?? DEFAULT_TIMEOUT_MS, () => {
        req.destroy()
        fail("replay timed out")
      })
      req.on("error", (err) => fail(String(err)))
      if (bodyBuf.length) req.write(bodyBuf)
      req.end()
    })
  }

  function persist(input: Input, result: Result): void {
    try {
      ProxyStore.insert({
        scheme: input.scheme,
        method: input.method.toUpperCase(),
        host: input.host,
        port: input.port,
        path: input.path,
        query: input.query ?? null,
        status: result.error ? null : result.status,
        duration_ms: result.duration_ms,
        in_scope: true,
        ingested: false,
        request_headers: input.headers,
        request_body: input.body ?? null,
        response_headers: result.error ? null : result.headers,
        response_body: result.error ? null : result.body,
        error: result.error,
      })
    } catch (e) {
      log.error("replay persist failed", { error: String(e), host: input.host, path: input.path })
    }
  }
}
