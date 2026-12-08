"""MCP stdio 冒烟测试：握手 -> list_tools -> 调一个工具。

用法: python mcp_smoke.py <server.py> [tool_name] [json_args]
"""
import asyncio
import json
import os
import sys

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

PY = sys.executable


async def main() -> int:
    script = os.path.abspath(sys.argv[1])
    tool = sys.argv[2] if len(sys.argv) > 2 else None
    args = json.loads(sys.argv[3]) if len(sys.argv) > 3 else {}

    params = StdioServerParameters(command=PY, args=[script], env={**os.environ})
    async with stdio_client(params) as (read, write):
        async with ClientSession(read, write) as session:
            init = await session.initialize()
            print("[init]", init.serverInfo.name, init.serverInfo.version, "proto", init.protocolVersion)
            tools = await session.list_tools()
            print(f"[tools] {len(tools.tools)}")
            for t in tools.tools:
                desc = (t.description or "").strip().splitlines()[0][:60] if t.description else ""
                print(f"  - {t.name}: {desc}")
            if not tool:
                return 0
            res = await session.call_tool(tool, args)
            print(f"[call {tool}] isError={res.isError}")
            for block in res.content:
                text = getattr(block, "text", None)
                if text is not None:
                    print(text[:1500])
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
