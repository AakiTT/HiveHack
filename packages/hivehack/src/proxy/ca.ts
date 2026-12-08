// Self-signed CA + per-host leaf certificate cache for the MITM proxy.
// Uses `node-forge` (pure JS, works under Bun & Node) to:
//   1. Generate a long-lived root CA on first launch (saved to Global.Path.config/proxy/)
//   2. Dynamically mint short-lived leaf certificates signed by that CA, keyed by SNI host
//
// The user must trust the root CA in their OS / browser store for HTTPS interception
// to work; otherwise clients will see TLS errors. The generated CA private key never
// leaves the local machine.

import fs from "fs/promises"
import path from "path"
import forge from "node-forge"
import { Global } from "../global"
import { Log } from "../util/log"

const log = Log.create({ service: "proxy.ca" })

const DIR = path.join(Global.Path.config, "proxy")
const CA_CERT_PATH = path.join(DIR, "ca.pem")
const CA_KEY_PATH = path.join(DIR, "ca.key.pem")

const ORG = "HiveHack Local Proxy"
const CN = "HiveHack Local Proxy CA"

export namespace ProxyCA {
  type Pair = { cert: forge.pki.Certificate; key: forge.pki.rsa.PrivateKey }

  let root: Pair | null = null
  const leafCache = new Map<string, { keyPem: string; certPem: string }>()

  function isIPv4(host: string) {
    return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)
  }
  function isIPv6(host: string) {
    return host.includes(":") && /^[0-9a-fA-F:]+$/.test(host)
  }

  async function exists(p: string) {
    return fs
      .stat(p)
      .then(() => true)
      .catch(() => false)
  }

  function generateRoot(): Pair {
    log.info("generating new root CA")
    const keys = forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 })
    const cert = forge.pki.createCertificate()
    cert.publicKey = keys.publicKey
    cert.serialNumber = "01" + forge.util.bytesToHex(forge.random.getBytesSync(16))
    cert.validity.notBefore = new Date()
    cert.validity.notAfter = new Date()
    cert.validity.notAfter.setFullYear(cert.validity.notAfter.getFullYear() + 10)
    const attrs = [
      { name: "commonName", value: CN },
      { name: "organizationName", value: ORG },
    ]
    cert.setSubject(attrs)
    cert.setIssuer(attrs)
    cert.setExtensions([
      { name: "basicConstraints", cA: true, critical: true },
      { name: "keyUsage", critical: true, keyCertSign: true, cRLSign: true, digitalSignature: true },
      { name: "extKeyUsage", serverAuth: true, clientAuth: true },
      { name: "subjectKeyIdentifier" },
    ])
    cert.sign(keys.privateKey, forge.md.sha256.create())
    return { cert, key: keys.privateKey }
  }

  async function persist(pair: Pair) {
    await fs.mkdir(DIR, { recursive: true })
    await fs.writeFile(CA_CERT_PATH, forge.pki.certificateToPem(pair.cert), "utf-8")
    await fs.writeFile(CA_KEY_PATH, forge.pki.privateKeyToPem(pair.key), { encoding: "utf-8", mode: 0o600 })
  }

  async function load(): Promise<Pair | null> {
    if (!(await exists(CA_CERT_PATH)) || !(await exists(CA_KEY_PATH))) return null
    const cert = forge.pki.certificateFromPem(await fs.readFile(CA_CERT_PATH, "utf-8"))
    const key = forge.pki.privateKeyFromPem(await fs.readFile(CA_KEY_PATH, "utf-8"))
    return { cert, key: key as forge.pki.rsa.PrivateKey }
  }

  /** Initialise the CA (load existing or generate new). Idempotent. */
  export async function init(): Promise<void> {
    if (root) return
    const loaded = await load()
    if (loaded) {
      root = loaded
      log.info("loaded existing root CA", { path: CA_CERT_PATH })
      return
    }
    const fresh = generateRoot()
    await persist(fresh)
    root = fresh
    log.info("persisted new root CA", { path: CA_CERT_PATH })
  }

  /** Returns the absolute filesystem path to the CA certificate (PEM). */
  export function certPath() {
    return CA_CERT_PATH
  }

  /** Returns the CA certificate PEM text (for HTTP /proxy/ca download). */
  export async function certPem(): Promise<string> {
    await init()
    return forge.pki.certificateToPem(root!.cert)
  }

  /**
   * Mint or fetch a leaf certificate for the given SNI host.
   * Cached in-memory for the process lifetime. Returns PEM strings ready for
   * `tls.createServer({ key, cert })`.
   */
  export async function leaf(host: string): Promise<{ key: string; cert: string }> {
    await init()
    const cached = leafCache.get(host)
    if (cached) return { key: cached.keyPem, cert: cached.certPem }

    const keys = forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 })
    const cert = forge.pki.createCertificate()
    cert.publicKey = keys.publicKey
    cert.serialNumber = "01" + forge.util.bytesToHex(forge.random.getBytesSync(16))
    cert.validity.notBefore = new Date(Date.now() - 24 * 60 * 60 * 1000)
    cert.validity.notAfter = new Date()
    cert.validity.notAfter.setFullYear(cert.validity.notAfter.getFullYear() + 1)
    cert.setSubject([
      { name: "commonName", value: host },
      { name: "organizationName", value: ORG },
    ])
    cert.setIssuer(root!.cert.subject.attributes)

    // @types/node-forge does not export the SAN entry shape; the runtime accepts
    // { type: 2 (DNS) | 7 (IP), value? | ip? } which is what node-forge documents.
    const altNames: Array<{ type: number; value?: string; ip?: string }> = []
    if (isIPv4(host) || isIPv6(host)) altNames.push({ type: 7, ip: host })
    else altNames.push({ type: 2, value: host })

    cert.setExtensions([
      { name: "basicConstraints", cA: false, critical: true },
      { name: "keyUsage", critical: true, digitalSignature: true, keyEncipherment: true },
      { name: "extKeyUsage", serverAuth: true, clientAuth: true },
      { name: "subjectAltName", altNames },
      { name: "subjectKeyIdentifier" },
      // AKI ties the leaf back to the root's SKI — some Windows/Chromium
      // chains refuse to validate without it, especially when the user
      // imported the root manually.
      {
        name: "authorityKeyIdentifier",
        keyIdentifier: root!.cert.generateSubjectKeyIdentifier().getBytes(),
        authorityCertIssuer: true,
        serialNumber: root!.cert.serialNumber,
      },
    ])
    cert.sign(root!.key, forge.md.sha256.create())

    const out = {
      keyPem: forge.pki.privateKeyToPem(keys.privateKey),
      certPem: forge.pki.certificateToPem(cert),
    }
    leafCache.set(host, out)
    return { key: out.keyPem, cert: out.certPem }
  }
}
