// HTTP/HTTPS MITM proxy that feeds captured traffic into the proxy-agent pipeline.
//
// Listens on a single TCP port and handles two flows:
//   - Plain HTTP: forwards the request upstream, captures the response, then ingests.
//   - HTTPS via CONNECT: terminates TLS using a CA-signed leaf certificate (per SNI),
//     re-issues the request to the real upstream over TLS, captures both halves,
//     ingests the decrypted plaintext.
//
// Scope filtering (config.proxy.scope) suppresses ingestion for hosts that don't match,
// while still proxying the bytes transparently so the user can keep browsing.

import http from "http"
import https from "https"
import net from "net"
import tls from "tls"
import zlib from "zlib"
import { URL } from "url"
import { ProxyCA } from "./ca"
import { Ingest, pickAuthHeaders } from "./ingest"
import { ProxyStore } from "./store"
import { Log } from "../util/log"
import { minimatch } from "minimatch"

const log = Log.create({ service: "proxy.server" })

const MAX_BODY_CAPTURE = 256 * 1024 // 256 KB body cap (per side)

// Default capture filters — drop static assets and non-API media so the
// table only contains things worth analysing. The proxy still forwards
// these bytes to the browser; "drop" means "don't persist + don't ingest".
const DEFAULT_EXCLUDE_EXTENSIONS = [
  "js", "mjs", "css",
  "png", "jpg", "jpeg", "gif", "webp", "avif", "bmp",
  "svg", "ico",
  "woff", "woff2", "ttf", "otf", "eot",
  "map",
  "mp4", "webm", "mp3", "ogg", "wav",
]

const DEFAULT_EXCLUDE_CONTENT_TYPES = [
  "image/",
  "font/",
  "video/",
  "audio/",
  "application/font",
]

export namespace ProxyServer {
  /**
   * Capture filters — evaluated before persistence/ingest. The proxy still
   * relays these requests to the upstream so the user's browsing keeps
   * working; "drop" only means we don't store them and don't feed them to
   * proxy-agent.
   */
  export type Filters = {
    /** File extensions (no dot) to drop, case-insensitive. Empty = no filter. */
    excludeExtensions?: string[]
    /** Response Content-Type prefixes to drop, case-insensitive. */
    excludeContentTypes?: string[]
    /** When set, only requests whose path starts with this prefix are kept. */
    includePathPrefix?: string
  }

  export const DEFAULT_FILTERS: Filters = {
    excludeExtensions: DEFAULT_EXCLUDE_EXTENSIONS,
    excludeContentTypes: DEFAULT_EXCLUDE_CONTENT_TYPES,
  }

  /**
   * Capture mode.
   *   - `realtime`: persist + immediately feed each captured request to proxy-agent
   *     (legacy behaviour, suitable for live pentest where the user watches a few endpoints).
   *   - `offline`: persist only. Nothing is fed to the agent automatically; the user picks
   *     a subset later in the UI and triggers `/proxy/traffic/ingest` to batch-replay them.
   *     Suited for high-volume passive recording / spider traffic.
   */
  export type Mode = "realtime" | "offline"

  export type Options = {
    host?: string
    port: number
    /** Optional glob list (e.g. ["*.target.com", "api.example.org"]); empty = capture everything. */
    scope?: string[]
    /** Force ingest into this session id; if omitted a new session is created on first capture. */
    sessionID?: string
    /** Override agent (default: proxy-agent via Ingest). */
    agent?: string
    /** Capture filters; see {@link Filters}. Defaults to {@link DEFAULT_FILTERS}. */
    filters?: Filters
    /** See {@link Mode}. Defaults to "realtime" for backwards compatibility. */
    mode?: Mode
    /**
     * When true, drop request/response pairs whose endpoint
     * (scheme, method, host, port, path) has already been seen during this run.
     * Bytes still flow to the client, only persistence and ingest are suppressed.
     * Counters live in the per-run state set up in {@link start}.
     */
    dedup?: boolean
  }

  // Per-run, in-memory dedup state. Lives outside Options so the user-facing
  // type stays clean and so it survives serialisation across the HTTP API.
  type RunState = { seen: Set<string>; dedupSkipped: number }
  const runStates = new WeakMap<Options, RunState>()
  function ensureState(opts: Options): RunState {
    let s = runStates.get(opts)
    if (!s) {
      s = { seen: new Set(), dedupSkipped: 0 }
      runStates.set(opts, s)
    }
    return s
  }

  function dedupKey(input: {
    scheme: string
    method: string
    host: string
    port: number
    path: string
  }): string {
    return [
      input.scheme,
      input.method,
      `${input.host}:${input.port}`,
      input.path,
    ].join("\u0000")
  }

  export type Handle = {
    port: number
    host: string
    stop: () => Promise<void>
  }

  function inScope(host: string, scope?: string[]) {
    if (!scope || scope.length === 0) return true
    return scope.some((pattern) => minimatch(host, pattern))
  }

  /** True ⇒ caller should NOT persist/ingest this request based on its URL path. */
  function shouldDropByPath(path: string, filters: Filters): boolean {
    if (filters.includePathPrefix && !path.startsWith(filters.includePathPrefix)) return true
    const exts = filters.excludeExtensions
    if (exts && exts.length) {
      const m = /\.([a-z0-9]+)$/i.exec(path)
      if (m) {
        const ext = m[1].toLowerCase()
        if (exts.some((e) => e.toLowerCase() === ext)) return true
      }
    }
    return false
  }

  /** True ⇒ caller should NOT persist/ingest this response based on its Content-Type. */
  function shouldDropByContentType(headers: Record<string, string>, filters: Filters): boolean {
    const prefixes = filters.excludeContentTypes
    if (!prefixes || prefixes.length === 0) return false
    const ct = (headers["content-type"] ?? "").toLowerCase()
    if (!ct) return false
    return prefixes.some((p) => ct.startsWith(p.toLowerCase()))
  }

  function buildRawRequest(method: string, url: string, headers: http.IncomingHttpHeaders, body: Buffer): string {
    const lines = [`${method} ${url} HTTP/1.1`]
    for (const [k, v] of Object.entries(headers)) {
      if (v === undefined) continue
      if (Array.isArray(v)) for (const item of v) lines.push(`${k}: ${item}`)
      else lines.push(`${k}: ${v}`)
    }
    lines.push("", body.toString("utf-8"))
    return lines.join("\r\n")
  }

  function flatHeaders(headers: http.IncomingHttpHeaders): Record<string, string> {
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(headers)) {
      if (v === undefined) continue
      out[k] = Array.isArray(v) ? v.join(", ") : String(v)
    }
    return out
  }

  // RFC 7230 hop-by-hop headers, plus the non-standard `proxy-connection` that
  // browsers send when configured with an HTTP proxy. These MUST NOT be forwarded
  // verbatim end-to-end. In particular leaving `transfer-encoding: chunked` on the
  // outbound response is the classic broken-page bug: Node's IncomingMessage has
  // already de-chunked the body, so re-advertising chunked encoding to the browser
  // makes it try to parse plain bytes as chunks and abort the response.
  const HOP_BY_HOP = new Set([
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailers",
    "transfer-encoding",
    "upgrade",
    "proxy-connection",
  ])

  function stripHopByHop(headers: http.IncomingHttpHeaders): http.IncomingHttpHeaders {
    // The `Connection` header may itself name additional hop-by-hop headers to drop.
    const drop = new Set<string>(HOP_BY_HOP)
    const conn = headers.connection
    const tokens = Array.isArray(conn) ? conn.join(",") : conn
    if (tokens) for (const name of tokens.split(",")) drop.add(name.trim().toLowerCase())
    const out: http.IncomingHttpHeaders = {}
    for (const [k, v] of Object.entries(headers)) {
      if (drop.has(k.toLowerCase())) continue
      out[k] = v
    }
    return out
  }

  /**
   * Proxy an incoming HTTP request to the real upstream and capture both halves.
   * `scheme` is "http" for direct HTTP requests and "https" for tunneled requests
   * after TLS termination.
   *
   * Streams bytes in both directions so the client never waits on the full
   * response and large pages aren't truncated. The capture buffers (capped at
   * {@link MAX_BODY_CAPTURE}) are tee-ed off the same data events.
   */
  function handle(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    scheme: "http" | "https",
    opts: Options,
    overrideHost?: string,
  ) {
    const startedAt = Date.now()
    const hostHeader = overrideHost ?? req.headers.host ?? ""
    const [hostname, portStr] = hostHeader.split(":")
    const port = portStr ? Number(portStr) : scheme === "https" ? 443 : 80
    const reqPath = req.url ?? "/"
    const qIdx = reqPath.indexOf("?")
    const pathOnly = qIdx === -1 ? reqPath : reqPath.slice(0, qIdx)
    const queryStr = qIdx === -1 ? null : reqPath.slice(qIdx + 1)
    const fullUrl = `${scheme}://${hostHeader}${reqPath}`
    const scoped = inScope(hostname, opts.scope)
    const filters = opts.filters ?? DEFAULT_FILTERS
    // Path-based drop is decided up front so we can skip the ingest pipeline
    // entirely for static assets while still relaying the bytes to the browser.
    const droppedByPath = shouldDropByPath(pathOnly, filters)

    const reqHeaders = flatHeaders(req.headers)
    const requestor = scheme === "https" ? https.request : http.request

    // ── Capture buffers ───────────────────────────────────────────────────
    // Tee request/response bodies into capped buffers as we forward bytes to
    // upstream/client. Truncation never affects what we forward, only what we
    // store/ingest.
    const reqChunks: Buffer[] = []
    const respChunks: Buffer[] = []
    function pushCapped(chunks: Buffer[], chunk: Buffer, sizeRef: { v: number }, truncRef: { v: boolean }) {
      if (truncRef.v) return
      sizeRef.v += chunk.length
      if (sizeRef.v > MAX_BODY_CAPTURE) {
        chunks.push(chunk.subarray(0, chunk.length - (sizeRef.v - MAX_BODY_CAPTURE)))
        truncRef.v = true
        return
      }
      chunks.push(chunk)
    }
    const reqSizeRef = { v: 0 }
    const reqTruncRef = { v: false }
    const respSizeRef = { v: 0 }
    const respTruncRef = { v: false }

    const persist = (input: {
      status: number | null
      respHeaders: Record<string, string> | null
      respBody: string | null
      ingested: boolean
      error?: string
    }) => {
      const reqBody = Buffer.concat(reqChunks)
      try {
        ProxyStore.insert({
          session_id: opts.sessionID ?? null,
          scheme,
          method: (req.method ?? "GET").toUpperCase(),
          host: hostname,
          port,
          path: pathOnly,
          query: queryStr,
          status: input.status,
          duration_ms: Date.now() - startedAt,
          in_scope: scoped,
          ingested: input.ingested,
          request_headers: reqHeaders,
          request_body: reqBody.length ? reqBody.toString("utf-8") : null,
          response_headers: input.respHeaders,
          response_body: input.respBody,
          error: input.error ?? null,
        })
      } catch (e) {
        log.error("persist failed", { error: String(e), host: hostname, path: pathOnly })
      }
    }

    const upstream = requestor(
      {
        host: hostname,
        port,
        method: req.method,
        path: reqPath,
        // Strip hop-by-hop headers (most importantly transfer-encoding) before
        // forwarding to upstream. Override Host with the absolute target so
        // virtual-hosted servers route correctly.
        headers: stripHopByHop({ ...req.headers, host: hostHeader }),
        // Don't auto-decompress; we forward bytes as-is to the client.
        rejectUnauthorized: false,
      },
      (upRes) => {
        // Forward headers immediately (minus hop-by-hop). Node will pick the
        // right framing (Content-Length vs chunked) for the outbound res based
        // on what we leave in. Critically, transfer-encoding is removed so the
        // client doesn't try to chunk-decode the already-de-chunked body.
        const fwdHeaders = stripHopByHop(upRes.headers)
        res.writeHead(upRes.statusCode ?? 502, fwdHeaders as http.OutgoingHttpHeaders)

        upRes.on("data", (chunk: Buffer) => {
          pushCapped(respChunks, chunk, respSizeRef, respTruncRef)
          // Always forward the full chunk regardless of capture truncation.
          res.write(chunk)
        })
        upRes.on("end", () => {
          res.end()
          void afterResponse(upRes.statusCode ?? 0, flatHeaders(upRes.headers))
        })
        upRes.on("error", (err) => {
          log.warn("response stream error", { error: String(err), host: hostname })
          res.end()
        })
      },
    )

    upstream.on("error", (err) => {
      log.warn("upstream error", { error: String(err), host: hostname })
      if (!res.headersSent) res.writeHead(502)
      res.end()
      // Even errors honour the path-level drop — a 502 on /static.js is noise.
      if (droppedByPath) return
      persist({ status: null, respHeaders: null, respBody: null, ingested: false, error: String(err) })
    })

    // Tee request body to upstream (full chunks) and capture buffer (capped).
    req.on("data", (chunk: Buffer) => {
      pushCapped(reqChunks, chunk, reqSizeRef, reqTruncRef)
      upstream.write(chunk)
    })
    req.on("end", () => upstream.end())
    req.on("error", (err) => {
      log.warn("request stream error", { error: String(err), host: hostname })
      upstream.destroy(err)
    })

    // Run filters/dedup/ingest/persist after the response has finished streaming.
    // The client already has the full payload by now, so this is purely bookkeeping.
    async function afterResponse(status: number, respHeaders: Record<string, string>) {
      // Apply capture filters: path-based decided pre-flight, content-type
      // checked now that response headers are known. Dropped requests are
      // already proxied; we just don't persist or ingest them.
      if (droppedByPath) return
      if (shouldDropByContentType(respHeaders, filters)) return

      const reqBody = Buffer.concat(reqChunks)

      // Capture-time dedup. Same semantics as the path/content-type drops:
      // bytes already went out to the client; we just suppress DB write + ingest
      // so the table doesn't fill with polling noise.
      if (opts.dedup) {
        const state = ensureState(opts)
        const key = dedupKey({
          scheme,
          method: req.method ?? "GET",
          host: hostname,
          port,
          path: pathOnly,
        })
        if (state.seen.has(key)) {
          state.dedupSkipped++
          return
        }
        state.seen.add(key)
      }

      // Offline mode = record only; user batch-replays selected rows from the UI later.
      const offline = (opts.mode ?? "realtime") === "offline"
      
      let decompressedBody = Buffer.concat(respChunks)
      const cleanRespHeaders = { ...respHeaders }
      const contentEncoding = respHeaders["content-encoding"]
      if (contentEncoding) {
        try {
          const encoding = contentEncoding.toLowerCase()
          if (encoding.includes("gzip")) {
            decompressedBody = zlib.gunzipSync(decompressedBody) as Buffer<ArrayBuffer>
            delete cleanRespHeaders["content-encoding"]
            if (cleanRespHeaders["content-length"]) {
              cleanRespHeaders["content-length"] = String(decompressedBody.length)
            }
          } else if (encoding.includes("deflate")) {
            decompressedBody = zlib.inflateSync(decompressedBody) as Buffer<ArrayBuffer>
            delete cleanRespHeaders["content-encoding"]
            if (cleanRespHeaders["content-length"]) {
              cleanRespHeaders["content-length"] = String(decompressedBody.length)
            }
          } else if (encoding.includes("br")) {
            decompressedBody = zlib.brotliDecompressSync(decompressedBody) as Buffer<ArrayBuffer>
            delete cleanRespHeaders["content-encoding"]
            if (cleanRespHeaders["content-length"]) {
              cleanRespHeaders["content-length"] = String(decompressedBody.length)
            }
          }
        } catch (err) {
          log.warn("failed to decompress body", { encoding: contentEncoding, error: String(err) })
        }
      }
      const respBodyStr = decompressedBody.toString("utf-8")

      let ingested = false
      if (scoped && !offline) {
        try {
          const raw = buildRawRequest(req.method ?? "GET", fullUrl, req.headers, reqBody)
          const auth = pickAuthHeaders(reqHeaders)
          await Ingest.submit({
            sessionID: opts.sessionID,
            rawRequest: raw,
            response: {
              status,
              headers: cleanRespHeaders,
              body: respBodyStr,
            },
            host: hostname,
            authHeaders: auth,
            agent: opts.agent,
          })
          ingested = true
        } catch (e) {
          log.error("ingest failed", { error: String(e), host: hostname, path: pathOnly })
        }
      }

      persist({
        status,
        respHeaders: cleanRespHeaders,
        respBody: respBodyStr,
        ingested,
      })
    }
  }

  /** Bridge a CONNECT tunnel through to a TLS server we host that performs MITM. */
  async function handleConnect(req: http.IncomingMessage, clientSocket: net.Socket, head: Buffer, opts: Options) {
    const [host, portStr] = (req.url ?? "").split(":")
    const port = Number(portStr) || 443
    if (!host) {
      clientSocket.end()
      return
    }

    if (!inScope(host, opts.scope)) {
      // Out of scope: blind tunnel, no MITM.
      log.info("connect blind tunnel (out of scope)", { host, port })
      const upstream = net.connect(port, host, () => {
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
        if (head.length) upstream.write(head)
        upstream.pipe(clientSocket)
        clientSocket.pipe(upstream)
      })
      upstream.on("error", (err) => {
        log.warn("blind tunnel upstream error", { host, port, error: String(err) })
        clientSocket.end()
      })
      clientSocket.once("close", () => upstream.destroy())
      clientSocket.on("error", () => upstream.end())
      return
    }

    let leaf: { key: string; cert: string }
    try {
      leaf = await ProxyCA.leaf(host)
    } catch (e) {
      log.error("leaf cert mint failed", { host, error: String(e) })
      clientSocket.end()
      return
    }

    log.info("mitm tls handshake start", { host, port })

    // Use https.createServer (NOT tls.createServer + manual emit) so that Node's
    // built-in TLS→HTTP wiring drives the request pipeline. Manually emitting
    // `connection` onto a plain http.Server has worked in some Node releases but
    // hangs silently under Bun's compiled binary — handshake completes, decrypted
    // bytes arrive at the TLSSocket, but no HTTP parser ever consumes them, so
    // the inner request handler never fires. Letting `https.Server` own both
    // halves is the canonical pattern used by mitmproxy / Charles / etc.
    const httpsServer = https.createServer({
      key: leaf.key,
      cert: leaf.cert,
      // Force HTTP/1.1 — the inner pipeline doesn't speak h2.
      ALPNProtocols: ["http/1.1"],
    })
    httpsServer.on("request", (innerReq: http.IncomingMessage, innerRes: http.ServerResponse) => {
      log.info("https request", {
        host,
        port,
        method: innerReq.method,
        url: innerReq.url,
      })
      try {
        handle(innerReq, innerRes, "https", opts, `${host}:${port}`)
      } catch (err) {
        log.error("https handle failed", { error: String(err) })
      }
    })
    httpsServer.on("secureConnection", (tlsSocket: tls.TLSSocket) => {
      log.info("mitm tls handshake ok", {
        host,
        port,
        alpn: tlsSocket.alpnProtocol || "none",
        cipher: tlsSocket.getCipher()?.name,
      })
    })
    httpsServer.on("tlsClientError", (err: Error) => {
      // Fired when the client aborts/rejects the handshake before secureConnection.
      // Most common cause: client doesn't trust our root CA.
      log.warn("tls handshake failed", { host, port, error: String(err) })
    })
    httpsServer.on("clientError", (err: Error, sock: net.Socket) => {
      log.warn("inner http client error", { host, port, error: String(err) })
      try {
        sock.destroy()
      } catch {
        /* ignore */
      }
    })

    httpsServer.listen(0, "127.0.0.1", () => {
      const addr = httpsServer.address() as net.AddressInfo
      const upstream = net.connect(addr.port, "127.0.0.1", () => {
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
        if (head.length) upstream.write(head)
        upstream.pipe(clientSocket)
        clientSocket.pipe(upstream)
      })
      upstream.on("error", (err) => {
        log.warn("mitm bridge upstream error", { host, port, error: String(err) })
        try {
          clientSocket.end()
        } catch {
          /* ignore */
        }
      })
      // Tear down the per-CONNECT https listener once the client disconnects so
      // we don't leak descriptors. .close() is async and safe to call multiple
      // times.
      const close = () => {
        upstream.destroy()
        try {
          httpsServer.close()
        } catch {
          /* ignore */
        }
      }
      clientSocket.once("close", close)
      clientSocket.once("error", (err) => {
        log.warn("client socket error during connect", { host, port, error: String(err) })
        close()
      })
    })
  }

  /** Start the proxy. Returns a handle that can be used to stop it. */
  export async function start(opts: Options): Promise<Handle> {
    await ProxyCA.init()
    const host = opts.host ?? "127.0.0.1"
    const sockets = new Set<net.Socket>()

    const server = http.createServer((req, res) => {
      // Direct HTTP via proxy: req.url is absolute (e.g. "http://target/path")
      const url = req.url ?? ""
      log.info("http request", { method: req.method, url, host: req.headers.host })
      if (/^https?:\/\//i.test(url)) {
        try {
          const u = new URL(url)
          req.url = u.pathname + u.search
          ;(req.headers as http.IncomingHttpHeaders).host = u.host
        } catch {
          /* ignore */
        }
      }
      try {
        handle(req, res, "http", opts)
      } catch (err) {
        log.error("http handle failed", { error: String(err) })
      }
    })

    server.on("connect", (req, socket, head) => {
      // Loud log so the user can confirm the browser actually sent CONNECT.
      // If you don't see this when visiting an https:// site, the client is
      // bypassing the proxy entirely (QUIC/HTTP3, system proxy not applied,
      // PAC rule, or HTTPS-only DNS). See README troubleshooting section.
      log.info("connect tunnel", { target: req.url, headLen: head.length })
      handleConnect(req, socket as net.Socket, head, opts).catch((err) =>
        log.error("connect failed", { error: String(err) }),
      )
    })

    server.on("connection", (socket: net.Socket) => {
      sockets.add(socket)
      socket.once("close", () => sockets.delete(socket))
    })

    server.on("clientError", (err: Error, sock: net.Socket) => {
      log.warn("outer http client error", { error: String(err) })
      try {
        sock.destroy()
      } catch {
        /* ignore */
      }
    })

    // Bind with a short retry loop. On Windows the port can remain in
    // TIME_WAIT for a moment after stop(), so a quick retry avoids failing
    // a legitimate restart while still surfacing a real conflict quickly.
    await new Promise<void>((resolve, reject) => {
      const tryListen = (attempt = 0) => {
        const onErr = (err: Error) => {
          server.removeAllListeners("listening")
          const errno = err as NodeJS.ErrnoException
          if (errno.code === "EADDRINUSE" && attempt < 10) {
            setTimeout(() => tryListen(attempt + 1), 200)
            return
          }
          reject(err)
        }
        server.once("error", onErr)
        server.once("listening", () => {
          server.removeListener("error", onErr)
          resolve()
        })
        server.listen(opts.port, host)
      }
      tryListen()
    })

    const addr = server.address() as net.AddressInfo
    log.info("proxy listening", { host, port: addr.port })

    return {
      host,
      port: addr.port,
      stop: () =>
        new Promise<void>((resolve) => {
          let settled = false
          let timer: ReturnType<typeof setTimeout> | undefined
          let sweepTimer: ReturnType<typeof setInterval> | undefined
          function finish() {
            if (settled) return
            settled = true
            if (timer) clearTimeout(timer)
            if (sweepTimer) clearInterval(sweepTimer)
            resolve()
          }
          // Stop accepting new connections, then keep destroying any lingering
          // sockets (including those that race between close() and the first
          // sweep) until the server is fully closed or we time out.
          server.close(finish)
          const sweep = () => {
            for (const socket of sockets) socket.destroy()
            sockets.clear()
          }
          sweep()
          sweepTimer = setInterval(sweep, 100)
          timer = setTimeout(finish, 5000)
        }),
    }
  }

  // ── Process-wide singleton control ──────────────────────────────────────────
  // Allows the HTTP API (POST /proxy/start, POST /proxy/stop) and the env-var
  // bootstrap in index.ts to share one running instance.

  type Active = { handle: Handle; opts: Options; startedAt: number }
  let active: Active | null = null

  export type Status = {
    running: boolean
    host?: string
    port?: number
    scope?: string[]
    sessionID?: string
    startedAt?: number
    filters?: Filters
    mode?: Mode
    dedup?: boolean
    /** Number of requests skipped by the dedup pass during this run. */
    dedupSkipped?: number
  }

  export function status(): Status {
    if (!active) return { running: false }
    const state = runStates.get(active.opts)
    return {
      running: true,
      host: active.handle.host,
      port: active.handle.port,
      scope: active.opts.scope,
      sessionID: active.opts.sessionID,
      startedAt: active.startedAt,
      filters: active.opts.filters ?? DEFAULT_FILTERS,
      mode: active.opts.mode ?? "realtime",
      dedup: active.opts.dedup ?? false,
      dedupSkipped: state?.dedupSkipped ?? 0,
    }
  }

  /**
   * Switch capture mode at runtime without restarting the proxy. Each in-flight handler
   * reads `opts.mode` lazily, so mutating the live `Options` object propagates to all
   * subsequent decisions.
   */
  export function setMode(mode: Mode): Status {
    if (!active) throw new Error("proxy not running")
    active.opts.mode = mode
    return status()
  }

  /**
   * Toggle capture-time dedup at runtime. Always wipes the seen set and counter so
   * the user sees a fresh slate after flipping the switch (avoids confusion when
   * disabling-then-reenabling on a long-running proxy).
   */
  export function setDedup(enabled: boolean): Status {
    if (!active) throw new Error("proxy not running")
    active.opts.dedup = enabled
    const state = ensureState(active.opts)
    state.seen.clear()
    state.dedupSkipped = 0
    return status()
  }

  /** Wipe the per-run dedup state without changing the toggle. */
  export function resetDedup(): void {
    if (!active) return
    const state = runStates.get(active.opts)
    if (!state) return
    state.seen.clear()
    state.dedupSkipped = 0
  }

  export function current(): Active | null {
    return active
  }

  /**
   * Start the singleton. If one is already running, throws unless the caller
   * stops it first via {@link stop}. Use this from the HTTP API and from the
   * env-var bootstrap.
   */
  export async function startSingleton(opts: Options): Promise<Status> {
    if (active) throw new Error("proxy already running")
    const handle = await start(opts)
    active = { handle, opts, startedAt: Date.now() }
    // Initialise per-run state up-front so status() can read counters even before
    // the first request arrives.
    ensureState(opts)
    return status()
  }

  export async function stopSingleton(): Promise<void> {
    if (!active) return
    const a = active
    await a.handle.stop()
    if (active === a) active = null
  }
}
