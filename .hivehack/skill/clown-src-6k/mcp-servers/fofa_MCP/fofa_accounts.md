# FOFA 账号与端点配置

策略：**优先主号** → 遇 429 / 请求频繁 / 820041 / 日上限 → **自动切备用1** → 再用 **备用2**。

| 角色 | 变量 | 备注 |
|------|------|------|
| 主号 primary | `FOFA_KEY`（官方另需 `FOFA_EMAIL`） | 必填 |
| 备用 backup | `FOFA_KEY_BACKUP` | 可选，只传 key |
| 备用2 backup2 | `FOFA_EMAIL_BACKUP2` / `FOFA_KEY_BACKUP2` | 可选，前两个用尽才用 |
| 端点 | `FOFA_API_BASE` | 默认 `https://fofa.info/api/v1/search/all`；FOFA 兼容代理填完整 search/all 端点 |

Key 只写在本目录 `.env`（已被 `.gitignore` 忽略）或项目 `.mcp.json` 的 `mcpServers.fofa.env`，不要抄进对话 / skill / knowledge-base / 报告。

## 配置位置

- 本目录 `.env`（独立运行时由 `python-dotenv` 加载）
- 项目根 `.mcp.json` → `mcpServers.fofa.env`（MCP 客户端注入，优先级高于 `.env`）
- 逻辑：`fofa.py` 内 `_account_list` + `_exhausted` + `_is_rate_limited`

## curl 备用（MCP 未热加载时）

主号 / 备用分别用对应 email+key（代理只传 key）调 `FOFA_API_BASE`。限流换下一个，不要空撞。

## 注意

- MCP 改 env 后需**重启 fofa MCP / 会话**才进进程；未重启时可用 curl 手动查询。
- 所有账号都限流 → 停 FOFA，挖已入库资产。
- 换机迁移：更新 `.env` 或 `.mcp.json` 中的绝对路径与 key 即可。
