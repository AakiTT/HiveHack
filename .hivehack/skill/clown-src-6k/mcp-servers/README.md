# MCP Servers

Clown 2.1 includes local MCP adapters for passive search enrichment and
content-aware collection.

## SnowEyes

Entry:

`snoweyes-mcp/snoweyes-mcp.js`

The server exposes read-only scan, content parsing, fingerprint, dictionary,
parameter, cache, and history tools. Probe planning and probe execution are
separate tools with explicit approval requirements.

Search MCP credentials are injected at runtime. No credentials are stored in
the package.