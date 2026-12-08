# Clown SRC 6K Skill (Universal)

Orchestrator-neutral edition of the Clown 2.1 evidence-first security
research workflow, converted from the Grok-specific package to the standard
agent-skill format. Any capable coding agent (TRAE, Claude Code, Codex,
Cursor, Grok) can run it.

## What's inside

- progressive specialist routing with six primary lanes;
- passive search MCP collection (fofa preconfigured);
- SnowEyes content and browser-runtime collection;
- asset graph normalization, deduplication, prioritization, and handoff;
- focused validation lanes, evidence gates, reporting, and replay support;
- local scripts, references, rules, and templates.

The distribution contains text, code, configuration, and tests only. Runtime
credentials are supplied through environment variables.

## Install / usage

1. Skill entry: `SKILL.md` (deep routing: `skills/skill/SKILL.md`).
2. MCP: the project `.mcp.json` registers the `fofa` server (uv + Python,
   FOFA-compatible endpoint). Credentials live in
   `mcp-servers/fofa_MCP/.env` (git-ignored) or the `.mcp.json` `env` block.
3. Optional adapters (hunter / quake / threatbook / zoomeye / snoweyes)
   live under `mcp-servers/`; add them to `.mcp.json` when keys are
   available.
4. The Grok-specific runtime hooks/supervisor and root `config.toml` from
   the original package are intentionally not part of this edition.

## MCP example (fofa)

```json
{
  "mcpServers": {
    "fofa": {
      "command": "uv",
      "args": [
        "run",
        "--project",
        "<skill-dir>/mcp-servers/fofa_MCP",
        "<skill-dir>/mcp-servers/fofa_MCP/fofa.py"
      ],
      "env": {
        "FOFA_KEY": "<key>",
        "FOFA_API_BASE": "https://fofa.info/api/v1/search/all"
      }
    }
  }
}
```
