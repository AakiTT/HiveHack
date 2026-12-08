import { describe, expect, test } from "bun:test"
import { EvidenceGate } from "../src/session/evidence-gate"

describe("EvidenceGate — severity ceiling", () => {
  test("caps an overclaimed missing-header finding", () => {
    const cap = EvidenceGate.capSeverity("Missing HSTS security header", "critical")
    expect(cap.capped).toBe(true)
    expect(cap.severity).toBe("low")
    expect(cap.original).toBe("critical")
  })

  test("caps CORS claims at medium", () => {
    expect(EvidenceGate.capSeverity("CORS misconfiguration allows any origin", "high").severity).toBe("medium")
  })

  test("is a ceiling, never a floor", () => {
    expect(EvidenceGate.capSeverity("SQL Injection in login", "info").severity).toBe("info")
    expect(EvidenceGate.capSeverity("SQL Injection in login", "critical").severity).toBe("critical")
  })

  test("unclassified high claims are left alone", () => {
    expect(EvidenceGate.capSeverity("Novel issue", "critical").capped).toBe(false)
  })
})

describe("EvidenceGate — impact oracle", () => {
  test("on-site redirect is not an open redirect", () => {
    const impact = EvidenceGate.evaluateImpact({
      title: "Open Redirect in returnUrl",
      evidence: [{ status: 302, headers: { Location: "https://app.example.com/home" }, origin: "https://www.example.com" }],
    })
    expect(impact.verdict).toBe("downgraded")
    expect(impact.severity).toBe("low")
  })

  test("identity-provider redirect is the intended login flow", () => {
    const impact = EvidenceGate.evaluateImpact({
      title: "Open Redirect in returnUrl",
      evidence: [{ status: 302, headers: { location: "https://accounts.google.com/o/oauth2" }, origin: "https://app.example.com" }],
    })
    expect(impact.verdict).toBe("downgraded")
  })

  test("realized off-site 302 proves the redirect", () => {
    const impact = EvidenceGate.evaluateImpact({
      title: "Open Redirect in returnUrl",
      evidence: [{ status: 302, headers: { Location: "https://evil.example.net/" }, origin: "https://app.example.com" }],
    })
    expect(impact.verdict).toBe("proven")
  })

  test("reflection alone does not prove XSS", () => {
    expect(EvidenceGate.evaluateImpact({ title: "Reflected XSS in search", evidence: [] }).severity).toBe("low")
    expect(EvidenceGate.evaluateImpact({ title: "Reflected XSS in search", evidence: [], executionProven: true }).verdict).toBe("proven")
  })

  test("authorization requires a granted-vs-denied differential", () => {
    const title = "IDOR on /api/orders/{id}"
    const insufficient = EvidenceGate.evaluateImpact({ title, evidence: [{ status: 200 }, { status: 200 }] })
    expect(insufficient.verdict).toBe("insufficient")
    const proven = EvidenceGate.evaluateImpact({ title, evidence: [{ status: 200 }, { status: 403 }] })
    expect(proven.verdict).toBe("proven")
  })

  test("unknown classes are left untouched", () => {
    expect(EvidenceGate.evaluateImpact({ title: "Business logic pricing bug", evidence: [] }).verdict).toBe("unmodeled")
  })
})

describe("EvidenceGate — verification tokens", () => {
  test("token is stable for the same session/evidence and differs across sessions", () => {
    const a = EvidenceGate.mintToken("s1", ["r2", "r1"], "body")
    expect(a).toBe(EvidenceGate.mintToken("s1", ["r1", "r2"], "body"))
    expect(a).not.toBe(EvidenceGate.mintToken("s2", ["r1", "r2"], "body"))
    expect(EvidenceGate.validate("s1", a)).toBe(false)
    EvidenceGate.record("s1", a)
    expect(EvidenceGate.validate("s1", a)).toBe(true)
    expect(EvidenceGate.validate("s2", a)).toBe(false)
    EvidenceGate.clear("s1")
    expect(EvidenceGate.validate("s1", a)).toBe(false)
  })
})

describe("EvidenceGate — combined gate", () => {
  test("applies cap and impact without ever raising severity", () => {
    const result = EvidenceGate.apply({
      sessionID: "s1",
      title: "Open Redirect in CORS-enabled login",
      claimed: "critical",
      evidenceIds: ["r1"],
      evidence: [{ status: 200, headers: {}, origin: "https://app.example.com" }],
    })
    // CORS cap lowers critical → medium, then the redirect impact oracle lowers
    // medium → low. The gate only ever lowers.
    expect(result.severity).toBe("low")
    expect(result.notes.filter((n) => n.includes("[EVIDENCE GATE]")).length).toBe(2)
    expect(result.verification).toBeDefined()
    expect(EvidenceGate.validate("s1", result.verification)).toBe(true)
  })

  test("code-only findings are not judged", () => {
    const result = EvidenceGate.apply({
      sessionID: "s1",
      title: "Reflected XSS in template",
      claimed: "high",
      evidenceIds: [],
      evidence: [],
    })
    expect(result.severity).toBe("high")
    expect(result.verification).toBeUndefined()
  })
})
