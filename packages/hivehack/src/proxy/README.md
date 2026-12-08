# HiveHack Local MITM Proxy

A local HTTP/HTTPS proxy that feeds captured traffic into the `proxy-agent`
pipeline. This is a **second ingest channel** alongside the existing browser
extension; both go through the same shared `Ingest.submit()` function and end
up driving the same vulnerability-testing subagents.

## Files

- `ca.ts` — generates / loads the root CA (saved under `<config>/proxy/`),
  mints per-host leaf certificates on demand using `node-forge`.
- `ingest.ts` — shared ingestion pipeline (session creation, credential
  bucketing, dedup, prompt building) used by both this proxy and the
  `POST /session/ingest` HTTP route.
- `server.ts` — Node `http`/`tls` based proxy: handles plain HTTP, CONNECT
  tunnels, and TLS MITM with dynamic SNI signing.

## Enable

The proxy is **opt-in** via environment variables; it stays off by default.

```powershell
$env:HIVEHACK_PROXY_PORT     = "8080"             # required, any free port
$env:HIVEHACK_PROXY_HOST     = "127.0.0.1"        # optional, default 127.0.0.1
$env:HIVEHACK_PROXY_SCOPE    = "*.target.com,api.example.org"  # optional glob list
$env:HIVEHACK_PROXY_SESSION_ID = "ses_..."        # optional, pin to existing session
bun run dev
```

You will see something like:

```
HiveHack web server listening on http://127.0.0.1:4096
HiveHack MITM proxy listening on 127.0.0.1:8080
  CA cert: C:\Users\<you>\AppData\Roaming\hivehack\proxy\ca.pem
  CA download: http://127.0.0.1:4096/proxy/ca
```

## Install the CA

For HTTPS interception to work you must trust the generated root CA on the
device that will route through the proxy. Pick one:

- **Download** `http://<host>:<webport>/proxy/ca` (or `/proxy/ca.crt`).
- Or copy the file printed at startup (path under `<config>/proxy/ca.pem`).

Platform notes:

- **Windows**: `certutil -addstore -user Root path\to\ca.pem`
  (or double-click → "Install Certificate" → "Trusted Root Certification
  Authorities").
- **macOS**: `security add-trusted-cert -d -r trustRoot -k ~/Library/Keychains/login.keychain-db ca.pem`
- **Linux** (Debian/Ubuntu): copy to `/usr/local/share/ca-certificates/hivehack-proxy.crt`
  then `sudo update-ca-certificates`.
- **Firefox**: about:preferences → Privacy & Security → Certificates →
  Authorities → Import → check "Trust this CA to identify websites".

## Point a client at it

Set HTTP/HTTPS proxy in the client / OS to `http://<HIVEHACK_PROXY_HOST>:<HIVEHACK_PROXY_PORT>`.

```powershell
# Verify with curl (Windows / mac / linux):
curl -x http://127.0.0.1:8080 https://httpbin.org/get
```

Each captured request is fed to the `proxy-agent` orchestrator. Hosts outside
`HIVEHACK_PROXY_SCOPE` are still proxied transparently but **not** ingested
(useful to ignore noise from unrelated traffic).

## Credentials

The ingest layer auto-buckets credentials by `(sessionID, host)`:

- First request to a host that carries auth headers (Authorization, Cookie,
  X-Auth-Token, …) creates a `WebCredential` labelled `auto:<host>`.
- Subsequent requests to the same host update the credential headers.
- Browser-extension credentials remain unaffected (they are explicitly
  registered with their own labels).

## Limitations

- HTTP/2 and WebSocket frames are not yet split (HTTP/2 is auto-downgraded
  by the upstream `https.request`; WS upgrades pass through but are not
  ingested).
- Bodies are captured up to 256 KB per direction (cap defined in
  `server.ts`); larger payloads are truncated with a marker.
- Leaf certs are cached in-memory only; they regenerate on each restart,
  so clients seeing pinned-cert warnings should clear pin caches.
