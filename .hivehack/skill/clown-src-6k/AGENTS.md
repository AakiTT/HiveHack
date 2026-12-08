# Clown 2.1 Agent Contract

## Entry

Read the root `SKILL.md`, establish scope, then load only the lane or
specialist required by the current signal.

## Runtime

- The orchestrating agent owns routing, budgets, state, and stop conditions.
- Search MCPs are passive candidate providers.
- SnowEyes is the content-aware collection lane.
- Active probes require explicit scope and impact checks.
- Fail closed on missing scope or unsafe state.

## Evidence

Every observation carries a scope reference, run identifier, timestamp,
collector, dedupe key, confidence, and evidence pointer. Redact secrets and
unnecessary personal data before storage or handoff.

## Handoff

Pass a compact summary to the next lane. Include the hypothesis, baseline,
comparison, impact signal, rollback rule, and owner.
