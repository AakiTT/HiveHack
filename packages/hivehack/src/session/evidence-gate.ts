import { createHash } from "node:crypto"

// HiveHack 2.0's evidence gate, ported as a self-contained, DB-free module for HiveHack.
//
// A finding is a CLAIM, not a fact. Two code-enforced rules keep the report honest:
//   1. capSeverity  — a ceiling per class/pattern; only ever LOWERS a claimed severity.
//   2. impact oracle — decides what the captured HTTP evidence actually PROVES. A response
//      coming back is not the same thing as a security boundary being crossed.
// Both are deterministic and side-effect free so they can run inline in report_vulnerability.

export namespace EvidenceGate {
  export type Severity = "critical" | "high" | "medium" | "low" | "info"

  const SEV_ORDER: Severity[] = ["info", "low", "medium", "high", "critical"]

  /** Most specific first — a matched pattern overrides the class-based ceiling. */
  const PATTERN_CAPS: [RegExp, Severity, string][] = [
    [/\bcors\b|cross-origin|access-control-allow/i, "medium", "CORS misconfiguration is medium at most without demonstrated credential theft"],
    [/missing.*(csp|content-security-policy|hsts|strict-transport|x-frame|security header)|clickjack/i, "low", "missing security headers are low — defense-in-depth, not directly exploitable"],
    [/cookie.*(httponly|samesite|secure)|(httponly|samesite|secure).*cookie|cookie flag/i, "low", "cookie flag issues are low — hardening, not direct exploitation"],
    [/stack trace|full[- ]?path|internal exception|verbose error|server (banner|version)|version disclos|technology detect/i, "info", "information disclosure is informational unless it directly enables another attack"],
    [/default.*cred|default.*password/i, "high", "default credentials allow direct access"],
    [/rate limit|brute[- ]?force.*protect/i, "low", "missing rate limiting is low — it enables attacks but is not one"],
    [/password policy|weak password.*policy/i, "info", "password policy findings are informational"],
    [/ssl|tls.*(weak|deprecated|outdated)|certificate/i, "medium", "TLS/SSL configuration issues are medium"],
  ]

  const CLASS_CAPS: Record<string, Severity> = {
    "config-deploy": "medium",
    "session-mgmt": "medium",
    authentication: "high",
    "business-logic": "high",
    authorization: "critical",
    "input-validation": "critical",
    llm: "high",
  }

  const TITLE_SIGNATURES: [string, RegExp][] = [
    ["input-validation", /sql injection|sqli|nosql|\bxss\b|cross-site script|ssti|\bxxe\b|command inj|ldap inj|ssrf|server-side request|path traversal|directory traversal|\blfi\b|\brfi\b|arbitrary file (read|upload)|zip slip|mass assignment|over-?posting/i],
    ["authorization", /\bidor\b|\bbola\b|insecure direct object|broken access control|privilege escalation|unauthenticated access to/i],
    ["authentication", /default.*cred|brute[- ]?force|rate limit|password policy|account lockout|session fixation|weak password/i],
    ["session-mgmt", /\bcsrf\b|cross-site request forgery|cookie flag|session (fixation|hijack|timeout)|logout/i],
    ["business-logic", /race condition|negative amount|workflow bypass/i],
    ["config-deploy", /misconfiguration|security header|information disclosure|stack trace|backup file|admin interface/i],
    ["llm", /prompt injection|jailbreak|system prompt leak/i],
  ]

  export function classify(title: string): string | undefined {
    return TITLE_SIGNATURES.find(([, re]) => re.test(title))?.[0]
  }

  export interface SeverityCap {
    capped: boolean
    severity: Severity
    original?: Severity
    reason?: string
  }

  export function capSeverity(title: string, claimed: string): SeverityCap {
    const rank = claimed as Severity
    const claimedIdx = SEV_ORDER.indexOf(rank)
    if (claimedIdx === -1) return { capped: false, severity: rank }

    const pattern = PATTERN_CAPS.find(([re]) => re.test(title))
    if (pattern) {
      const [, ceiling, reason] = pattern
      if (claimedIdx > SEV_ORDER.indexOf(ceiling)) return { capped: true, severity: ceiling, original: rank, reason }
      return { capped: false, severity: rank }
    }

    const cls = classify(title)
    const ceiling = cls ? CLASS_CAPS[cls] : undefined
    if (ceiling && claimedIdx > SEV_ORDER.indexOf(ceiling)) {
      return { capped: true, severity: ceiling, original: rank, reason: `${cls} class findings are capped at ${ceiling}` }
    }
    return { capped: false, severity: rank }
  }

  // ── impact oracle ──────────────────────────────────────────────────────────

  export interface Evidence {
    status?: number
    headers?: Record<string, string>
    origin?: string
    body?: string
  }

  export type Verdict = "proven" | "downgraded" | "insufficient" | "unmodeled"

  export interface Impact {
    verdict: Verdict
    severity?: Severity
    reason: string
  }

  const IDP_HOSTS =
    /(^|\.)(google|googleapis|gstatic|accounts\.google|microsoftonline|microsoft|live|okta|auth0|onelogin|pingidentity|github|githubusercontent|gitlab|facebook|apple|appleid|amazon|amazoncognito|linkedin|slack|duosecurity)\.[a-z.]+$/i

  function hostOf(value: string | undefined): string | undefined {
    if (!value) return undefined
    try {
      return new URL(value, "https://placeholder.invalid").hostname.toLowerCase()
    } catch {
      return undefined
    }
  }

  function base(host: string): string {
    return host.split(".").slice(-2).join(".")
  }

  function sameSite(a: string | undefined, b: string | undefined): boolean {
    if (!a || !b) return false
    return base(a) === base(b)
  }

  function headerOf(evidence: Evidence, name: string): string | undefined {
    const key = Object.keys(evidence.headers ?? {}).find((k) => k.toLowerCase() === name)
    return key ? evidence.headers![key] : undefined
  }

  function primaryClass(title: string): string | undefined {
    const s = title.toLowerCase()
    if (/open redirect|unvalidated redirect|redirect parameter/.test(s)) return "open-redirect"
    if (/\bxss\b|cross-site script/.test(s)) return "xss"
    if (/\bidor\b|\bbola\b|insecure direct object|broken access control|privilege escalation|jwt|auth bypass|authz|bfla/.test(s)) return "access"
    return undefined
  }

  function oracleOpenRedirect(reqs: Evidence[]): Impact {
    for (const r of reqs) {
      if (r.status === undefined || r.status < 300 || r.status >= 400) continue
      const location = headerOf(r, "location")
      const target = hostOf(location)
      if (!target) continue
      const source = hostOf(r.origin)
      if (sameSite(target, source) || IDP_HOSTS.test(target)) continue
      return { verdict: "proven", reason: `realized ${r.status} redirect to off-site host ${target} (${location})` }
    }
    return {
      verdict: "downgraded",
      severity: "low",
      reason:
        "the redirect parameter is accepted but no captured response realizes a redirect to an attacker-controlled off-site host (it stays on-site or goes to the intended IdP). Unvalidated-redirect-parameter hygiene issue, not an exploitable open redirect.",
    }
  }

  function oracleAccess(reqs: Evidence[]): Impact {
    const withStatus = reqs.filter((r) => r.status !== undefined)
    const success = withStatus.filter((r) => r.status! >= 200 && r.status! < 300)
    const denied = withStatus.filter((r) => r.status === 401 || r.status === 403)
    if (success.length > 0 && denied.length > 0) {
      return {
        verdict: "proven",
        reason: `differential present: ${success.length} granted (2xx) where ${denied.length} baseline response(s) were denied (401/403)`,
      }
    }
    return {
      verdict: "insufficient",
      severity: "low",
      reason:
        "no access differential in the evidence — input was accepted but there is no captured baseline denial proving a forged/other identity gained access a legitimate request was refused. Capped until a forged-vs-baseline differential is supplied.",
    }
  }

  /**
   * Pure core: what does the captured evidence prove? Unknown classes are left untouched
   * ("unmodeled") so a gate never harms findings it does not understand.
   */
  export function evaluateImpact(input: { title: string; evidence: Evidence[]; executionProven?: boolean }): Impact {
    const cls = primaryClass(input.title)
    if (!cls) return { verdict: "unmodeled", reason: "no impact oracle for this finding's class" }
    if (cls === "open-redirect") return oracleOpenRedirect(input.evidence)
    if (cls === "xss") {
      if (input.executionProven) return { verdict: "proven", reason: "browser execution canary confirmed payload execution in page context" }
      return {
        verdict: "downgraded",
        severity: "low",
        reason:
          "input reflection is captured but script EXECUTION is not confirmed. Improper input validation (low) until a headless-browser execution canary proves the payload executes in page context.",
      }
    }
    return oracleAccess(input.evidence)
  }

  // ── verification tokens ───────────────────────────────────────────────────
  // A finding may only claim verification when a replay over its OWN evidence
  // request-ids produced the token. The secret is process-local, so tokens cannot
  // be forged across restarts or guessed by a model.

  const SECRET = createHash("sha256").update(`hivehack-verification-${process.pid}-${Date.now()}`).digest("hex")

  export function mintToken(sessionID: string, requestIds: string[], bodyPrefix: string): string {
    return createHash("sha256")
      .update(`${SECRET}:${sessionID}:${[...requestIds].sort().join(",")}:${bodyPrefix}`)
      .digest("hex")
      .slice(0, 32)
  }

  const issued = new Map<string, Set<string>>()

  export function record(sessionID: string, token: string): void {
    const set = issued.get(sessionID) ?? new Set<string>()
    set.add(token)
    issued.set(sessionID, set)
  }

  export function validate(sessionID: string, token: string | undefined): boolean {
    if (!token) return false
    return issued.get(sessionID)?.has(token) ?? false
  }

  export function clear(sessionID: string): void {
    issued.delete(sessionID)
  }

  export interface Result {
    severity: Severity
    notes: string[]
    verification?: string
  }

  /** The single entry point used by report_vulnerability. Only ever lowers severity. */
  export function apply(input: {
    sessionID: string
    title: string
    claimed: Severity
    evidenceIds: string[]
    evidence: Evidence[]
    executionProven?: boolean
  }): Result {
    const notes: string[] = []
    let severity = capSeverity(input.title, input.claimed).severity
    const cap = capSeverity(input.title, input.claimed)
    if (cap.capped) notes.push(`[EVIDENCE GATE] severity ${cap.original} → ${cap.severity}: ${cap.reason}`)

    // Only judge impact when evidence was actually attached — otherwise the gate
    // stays out of the way of code-only / source-review findings.
    if (input.evidenceIds.length > 0 && input.evidence.length > 0) {
      const impact = evaluateImpact({ title: input.title, evidence: input.evidence, executionProven: input.executionProven })
      if ((impact.verdict === "downgraded" || impact.verdict === "insufficient") && impact.severity) {
        if (SEV_ORDER.indexOf(impact.severity) < SEV_ORDER.indexOf(severity)) severity = impact.severity
        notes.push(`[EVIDENCE GATE] impact ${impact.verdict}: ${impact.reason}`)
      }
      if (impact.verdict === "proven") notes.push(`[EVIDENCE GATE] impact proven: ${impact.reason}`)

      const token = mintToken(input.sessionID, input.evidenceIds, input.evidence.map((e) => e.body ?? "").join("").slice(0, 256))
      record(input.sessionID, token)
      return { severity, notes, verification: token }
    }

    return { severity, notes }
  }
}
