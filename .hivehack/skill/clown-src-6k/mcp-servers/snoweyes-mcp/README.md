# SnowEyes MCP

Local Node MCP backend for the Clown 2.1 information collection lane.

It provides:

- URL, HTML, JavaScript, and response parsing;
- route, API, parameter, framework, and authentication-signal extraction;
- local dictionaries and fingerprint helpers;
- normalized scan caching and run history;
- bounded probe planning with a separate execution gate.

Run:

```powershell
node snoweyes-mcp.js
```

The server uses JSON-RPC over standard input and output. Keep credentials and
browser session values outside the package.
