<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/lockup-dark.svg">
    <img src="assets/brand/lockup-light.svg" alt="HiveHack" width="520">
  </picture>
</p>

<h3 align="center">为攻击性安全而生的自主 AI 智能体平台</h3>

<p align="center">
  从信息搜集到漏洞验证，从攻击路径推演到报告交付 —— 一个平台，全程自主。
</p>

<p align="center">
  <a href="#功能实景">功能实景</a> &bull;
  <a href="#简介">简介</a> &bull;
  <a href="#核心能力">核心能力</a> &bull;
  <a href="#智能体矩阵">智能体矩阵</a> &bull;
  <a href="#测试工作流">工作流</a> &bull;
  <a href="#快速开始">快速开始</a> &bull;
  <a href="#配置">配置</a> &bull;
  <a href="#项目结构">项目结构</a> &bull;
  <a href="#开发">开发</a> &bull;
  <a href="#许可证与免责声明">许可证</a>
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-1.1.10-00ff41?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/license-AGPL--3.0-00ff41?style=flat-square" />
  <img alt="Platform" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-00ff41?style=flat-square" />
  <img alt="Runtime" src="https://img.shields.io/badge/runtime-Bun%201.3.9%2B-00ff41?style=flat-square" />
  <img alt="Models" src="https://img.shields.io/badge/LLM-多模型支持-00ff41?style=flat-square" />
</p>

---

## 功能实景

> 以下截图来自真实运行的 HiveHack v1.1.10，使用隔离环境中的演示数据（`example.com` 等），不含任何真实目标信息。

<table>
<tr>
<td width="50%" valign="top">

**工作台首页**

今日概览、最近任务、项目视图、漏洞分布一屏汇总。

<img src="assets/screenshots/workbench.png" alt="工作台首页" width="100%">

</td>
<td width="50%" valign="top">

**态势感知大屏**

任务状态、漏洞统计、Token 消耗与工具调用实时可视。

<img src="assets/screenshots/dashboard.png" alt="态势感知大屏" width="100%">

</td>
</tr>
<tr>
<td width="50%" valign="top">

**智能体会话**

任务拆解、工具调用、证据与结论在同一会话中展开。

<img src="assets/screenshots/session.png" alt="智能体会话" width="100%">

</td>
<td width="50%" valign="top">

**任务管理**

跨项目的会话列表，支持按状态筛选与批量操作。

<img src="assets/screenshots/tasks.png" alt="任务管理" width="100%">

</td>
</tr>
<tr>
<td width="50%" valign="top">

**漏洞看板**

按严重度汇总，支持项目、CWE、状态与时间范围过滤。

<img src="assets/screenshots/vulnerabilities.png" alt="漏洞看板" width="100%">

</td>
<td width="50%" valign="top">

**MCP 服务**

内置情报适配器与自定义 MCP 服务的开关与配置入口。

<img src="assets/screenshots/mcp.png" alt="MCP 服务" width="100%">

</td>
</tr>
<tr>
<td width="50%" valign="top">

**技能库**

内置方法论技能与自定义技能目录的统一管理。

<img src="assets/screenshots/skills.png" alt="技能库" width="100%">

</td>
<td width="50%" valign="top">

**代理与流量**

MITM 代理开关、作用域配置与捕获请求的实时分析状态。

<img src="assets/screenshots/proxy.png" alt="代理与流量" width="100%">

</td>
</tr>
<tr>
<td width="50%" valign="top">

**浏览器采集**

hackbrowser 会话、脚本与注入行为的可视化配置。

<img src="assets/screenshots/hackbrowser.png" alt="浏览器采集" width="100%">

</td>
<td width="50%" valign="top">

**系统设置**

模型提供商、权限、日志与登录保护的集中配置。

<img src="assets/screenshots/settings.png" alt="系统设置" width="100%">

</td>
</tr>
</table>

---

## 简介

传统安全测试依赖人工编排数十种工具，重复劳动占据了大量本可用于深度分析的时间。

**HiveHack 将这一切交给智能体。** 它不是一个简单的工具调用器，而是一个理解安全方法论、能够自主规划、执行、复盘的 AI 红队成员：你设定目标，它推进全程 —— 侦察、试探、验证、转向、总结，环环相扣。

平台由三部分组成：

| 组成 | 说明 |
| --- | --- |
| **核心服务端** | 智能体运行时、工具编排、漏洞与上下文存储、OpenAPI 接口 |
| **Web 工作台** | 会话交互、漏洞看板、攻击路径图谱、TODO 与上下文视图 |
| **桌面端** | 基于 Electron 的跨平台客户端，内置服务端与浏览器采集能力 |

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/architecture-dark.svg">
    <img src="assets/readme/architecture-light.svg" alt="HiveHack 平台架构" width="100%">
  </picture>
</p>

<p align="center">
  <sub>接入层 → 核心服务 → 外部能力：所有请求经由权限网关，按 allow / ask / deny 策略执行</sub>
</p>

> 本项目为 **Web 优先** 架构：服务端启动后在浏览器中访问工作台即可使用，不依赖终端 TUI。

---

## 核心能力

<table>
<tr>
<td width="50%">

**自主任务规划**

依据目标特征动态拆解任务，自主决定测试顺序与深度，随发现实时调整策略，无需逐步指令。

</td>
<td width="50%">

**多智能体协同**

面向不同技术领域的专业智能体各司其职，在统一调度下协同作业，复杂任务自动分派、并行推进。

</td>
</tr>
<tr>
<td width="50%">

**全流程信息搜集**

被动情报与主动探测结合，多源信息自动汇聚、交叉印证，为后续测试构建完整目标画像。

</td>
<td width="50%">

**漏洞发现与验证**

遵循 OWASP WSTG 等主流框架，覆盖常见与深层 Web 风险，以最小化、非破坏性的方式验证真实性。

</td>
</tr>
<tr>
<td width="50%">

**攻击路径可视化**

测试进展实时沉淀为语义化图谱，目标、发现、利用链层层展开，攻防态势一图尽览。

</td>
<td width="50%">

**自动化报告交付**

测试结论自动结构化为标准报告，漏洞详情、影响评估与处置建议一并呈现，即测即得。

</td>
</tr>
</table>

---

## 智能体矩阵

平台内置按领域划分的智能体，每个都携带对应方法论与测试知识：

| 智能体 | 领域 | 职责 |
| --- | --- | --- |
| `hivehack` | 综合 | 主智能体，全权限调度：侦察、验证、报告 |
| `info-gathering` | 侦察 | 资产测绘、指纹识别、被动情报聚合 |
| `web-application` | Web | OWASP WSTG / Top 10 全流程测试 |
| `api-unauth-testing` | API | 未授权访问、越权、批量赋值专项 |
| `cloud-security` | 云 | AWS / Azure / GCP 配置错误与暴露面 |
| `internal-network` | 内网 | AD / Kerberos、横向移动、跳板穿透 |
| `mobile-application` | 移动端 | Android / iOS 静态与动态分析 |
| `proxy-agent` | 流量 | 拦截并改写请求，按漏洞类别分派验证 |

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/agents-dark.svg">
    <img src="assets/readme/agents-light.svg" alt="HiveHack 智能体协同" width="100%">
  </picture>
</p>

<p align="center">
  <sub>主智能体统一调度，领域智能体并行推进，proxy-agent 负责逐类验证</sub>
</p>

`proxy-agent` 之下还有 7 个专项测试器，负责具体漏洞类别的请求构造与验证：

`IDOR` · `授权绕过` · `批量赋值` · `注入` · `认证` · `业务逻辑` · `SSRF`

此外 `general` / `explore` 负责通用任务与代码检索，`compaction` / `title` / `summary` 等负责会话维护。

---

## 测试工作流

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/workflow-dark.svg">
    <img src="assets/readme/workflow-light.svg" alt="HiveHack 测试工作流" width="100%">
  </picture>
</p>

<p align="center">
  <sub>六步闭环：目标接入 → 资产测绘 → 攻击面建模 → 漏洞验证 → 证据收敛 → 报告交付</sub>
</p>

智能体在任一步骤发现新线索时，会自动回到上一步补充侦察 —— 这是循环推进，而非单向流水线。

---

## 内置工具

智能体通过以下工具与目标环境交互（共 45+ 项，按类别）：

| 类别 | 工具 |
| --- | --- |
| 文件与代码 | `read` `write` `edit` `multiedit` `apply_patch` `glob` `grep` `list` `codesearch` `lsp` |
| 执行与编排 | `bash` `task` `batch` `todowrite` `todoread` `question` `skill` `goal_complete` `tool_search` `load_tools` `list_loaded_tools` `unload_tools` |
| 记忆与黑板 | `memory_read` `memory_write` `memory_search` `memory_context` `blackboard_get` `blackboard_list` `blackboard_search` `blackboard_write` |
| Web 与流量 | `webfetch` `websearch` `hackbrowser` `har_import` `http_replay` |
| 安全专用 | `vortex_scan` `report_vulnerability` `web_get_session_context` `web_get_vulnerabilities` `web_get_vuln_detail` `web_get_request_detail` `web_write_role` `web_write_object` `web_write_object_value` `web_write_function` `web_update_credential_claims` |

> `load_tools` / `unload_tools` 让智能体按需装载工具子集，避免上下文被大量工具定义占满。

---

## 内置 MCP 适配器

`mcp-servers/` 下提供被动情报类 MCP 服务，服务端启动时自动探测目录并注册（除 FOFA 外默认 `enabled: false`，填好 Key 后需在配置或界面中启用）：

| 适配器 | 能力 | 凭证 |
| --- | --- | --- |
| `fofa_MCP` | FOFA 资产测绘查询 | `FOFA_EMAIL` + `FOFA_KEY` |
| `hunter_MCP` | Hunter 鹰图资产查询 | `HUNTER_API_KEY` |
| `quake_MCP` | Quake 空间测绘 | `QUAKE_API_KEY` |
| `zoomeye_MCP` | ZoomEye 网络空间搜索 | `ZOOMEYE_API_KEY` |
| `threatbook_MCP` | 微步在线威胁情报 | `THREATBOOK_API_KEY` |
| `snoweyes-mcp` | 内容解析、指纹、字典与探测编排 | 无 |

自定义 MCP 服务在 `hivehack.json` 的 `mcp` 字段中声明，支持 `local`（stdio）与 `remote`（HTTP）两种类型：

```json
{
  "mcp": {
    "my-server": {
      "type": "local",
      "command": ["npx", "-y", "@scope/my-mcp"],
      "enabled": true
    }
  }
}
```

---

## 技能系统

技能是可复用的方法论包（`SKILL.md` + 参考资料 + 脚本），智能体按任务自动匹配加载：

- 内置技能库位于 `.hivehack/skill/`
- 通过 `hivehack.json` 的 `skills` 字段追加自定义技能目录
- 支持环境变量 `HIVEHACK_SKILL_GLOB` 指定额外扫描路径

---

## 快速开始

### 环境要求

| 依赖 | 版本 | 说明 |
| --- | --- | --- |
| [Bun](https://bun.sh) | **1.3.9+** | 必需，运行时与包管理器 |
| Node.js | 22+ | 部分构建工具需要 |
| Git | 任意较新版本 | 会话快照与代码检索 |
| Docker | 可选 | 容器化部署 |

### 安装与启动

```bash
git clone https://github.com/<your-org>/hivehack.git
cd hivehack

bun install

# 启动核心服务端（默认 http://localhost:5555）
bun run dev
```

启动后浏览器访问 `http://localhost:5555` 进入 Web 工作台。

```bash
# 仅启动 Web 前端（Vite 热更新）
bun run dev:web

# 启动桌面端（Electron）
bun run dev:desktop
```

> 默认不启用登录认证，本机启动后直接进入工作台。
> 若需对外暴露（局域网 / 公网 / 隧道），请设置 `HIVEHACK_SERVER_PASSWORD`，或在界面中开启密码保护。

### 构建桌面端

```bash
bun run build:desktop        # 当前平台
bun run build:desktop:win    # Windows NSIS 安装包
```

产物位于 `packages/desktop/release/`：Windows 为 `HiveHack-Setup-<version>-x64.exe`，macOS 为 `dmg`，Linux 为 `tar.gz`。

> 首次构建会编译服务端 sidecar 与内置技能资源，耗时较长且需要网络。

---

## 配置

配置文件为项目根目录的 `hivehack.json`（或 `hivehack.jsonc`），也可用 `HIVEHACK_CONFIG` 指定路径。

加载顺序（后者覆盖前者）：

1. 全局配置 `~/.config/hivehack/hivehack.json{,c}`
2. 自定义配置（`HIVEHACK_CONFIG` 指定的文件）
3. 项目配置 `hivehack.json{,c}`
4. `.hivehack/` 目录（`agents/`、`commands/`、`plugins/`、`hivehack.json{,c}`）
5. 内联配置（`HIVEHACK_CONFIG_CONTENT`）

### 模型配置

```json
{
  "$schema": "https://hivehack.io/config.json",
  "model": "anthropic/claude-sonnet-4-5",
  "small_model": "anthropic/claude-haiku-4-5",
  "provider": {
    "anthropic": {
      "options": { "apiKey": "sk-ant-..." }
    },
    "openai": {
      "options": { "apiKey": "sk-..." }
    }
  }
}
```

- 模型以 `provider/model` 格式指定，提供商清单来自 [models.dev](https://models.dev)，支持 Anthropic、OpenAI、Google、OpenRouter、Bedrock、Azure 及任意 OpenAI 兼容端点。
- 也可不写 `apiKey`，改用提供商约定的环境变量（如 `ANTHROPIC_API_KEY`、`OPENAI_API_KEY`）。
- `small_model` 用于标题生成、会话压缩等轻量任务。
- `llm_judge.enabled` 可开启工具调用守门模型，对高危动作二次审核。

### 常用环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HIVEHACK_HOST` | `0.0.0.0` | 服务监听地址 |
| `HIVEHACK_PORT` | `5555` | 服务监听端口 |
| `HIVEHACK_SERVER_USERNAME` | `hivehack` | Web 工作台登录用户名 |
| `HIVEHACK_SERVER_PASSWORD` | 空 | 设置后启用登录校验，**对外暴露时务必配置** |
| `HIVEHACK_VERBOSE` | 空 | 设为 `1` 时日志输出到终端而非文件 |
| `HIVEHACK_CONFIG` | 空 | 指定配置文件路径 |
| `HIVEHACK_PROXY_PORT` | 空 | 启用 MITM 代理，用于流量捕获与重放 |
| `HIVEHACK_PROXY_SCOPE` | 空 | 代理作用域，如 `*.target.com,api.example.org` |
| `HIVEHACK_PROXY_SESSION_ID` | 空 | 将代理流量固定写入指定会话 |
| `HIVEHACK_MODELS_URL` | `https://models.dev` | 模型清单来源 |
| `HIVEHACK_DISABLE_MODELS_FETCH` | 空 | 离线环境设为 `1`，不联网拉取模型清单 |
| `HIVEHACK_RESOURCES_PATH` | 空 | 桌面端打包后的资源目录（技能、宠物素材） |

### 权限模型

所有工具调用受 `permission` 约束，取值为 `allow` / `ask` / `deny`：

```json
{
  "permission": {
    "*": "ask",
    "bash": "allow",
    "edit": "ask",
    "webfetch": "allow"
  }
}
```

> 面向公开环境时，建议至少保留 `edit` 与 `bash` 的 `ask`，避免智能体在未经确认的情况下改动系统。

---

## 项目结构

```
hivehack/
├── packages/
│   ├── hivehack/      # 核心服务端：Agent 运行时、工具、Provider、存储、OpenAPI
│   ├── app/           # Web 工作台（Solid + Vite）
│   ├── desktop/       # Electron 桌面端与打包配置
│   ├── ui/            # 共享 UI 组件、主题、字体
│   ├── sdk/           # JS/TS SDK（由 OpenAPI 生成）
│   ├── plugin/        # 插件系统
│   ├── hackbrowser/   # 浏览器侧采集能力
│   ├── vortex/        # 扫描引擎与请求重放
│   ├── containers/    # 容器化运行支持
│   └── util/          # 公共工具
├── sdks/              # 多语言 SDK
├── mcp-servers/       # 内置 MCP 适配器与冒烟测试脚本
├── .hivehack/skill/   # 内置技能库
├── pet/               # 桌面宠物素材
├── docs/              # 架构设计文档
├── script/            # 构建与发布脚本
├── nix/               # Nix 构建支持
└── patches/           # 依赖补丁
```

---

## 开发

### 常用命令

| 命令 | 说明 |
| --- | --- |
| `bun run dev` | 启动核心服务端（含 Web 工作台） |
| `bun run dev:web` | 仅启动 Web 前端 |
| `bun run dev:desktop` | 启动 Electron 桌面端 |
| `bun run build:desktop` | 构建当前平台安装包 |
| `bun run build:desktop:win` | 构建 Windows 安装包 |
| `bun run typecheck` | 全仓类型检查（turbo） |

### 测试与校验

```bash
cd packages/hivehack
bun test                     # 单元与集成测试
bun test test/tool           # 仅工具层

cd ../..
bun run typecheck
```

> 根目录的 `bun run test` 被显式禁用，请进入具体包执行测试。

### OpenAPI 与 SDK

```bash
cd packages/hivehack
bun run src/index.ts generate > openapi.json
```

前端与 SDK 的类型由该规范生成，修改接口后请同步重新生成。

### 扩展开发

| 目标 | 入口 |
| --- | --- |
| 新增智能体 | `packages/hivehack/src/agent/agent.ts` + `src/agent/prompt/*.txt` |
| 新增工具 | `packages/hivehack/src/tool/`，并在 `registry.ts` 注册 |
| 新增模型提供商 | `packages/hivehack/src/provider/` |
| 新增 MCP 适配器 | `mcp-servers/<name>_MCP/`，实现 stdio MCP 服务 |
| 新增技能 | `.hivehack/skill/<name>/SKILL.md` |

更多细节见 [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md) 与 [docs/ARCHITECTURE_DEEP_DIVE.md](docs/ARCHITECTURE_DEEP_DIVE.md)。

---

## 安全边界

自主不等于无序。平台在系统层面内置多重约束，确保自动化行为处于可控范围：

- **范围限定**：仅对显式声明的目标发起请求，越界即拒绝
- **权限分级**：工具调用按 `allow` / `ask` / `deny` 管控，高危操作默认需确认
- **非破坏性验证**：优先最小化验证，避免写操作与数据破坏
- **完整留痕**：请求、响应、推理与决策全程可回溯
- **登录保护**：默认关闭，可一键开启密码保护（界面或 `HIVEHACK_SERVER_PASSWORD`）

---

## 适用场景

- 授权渗透测试项目的前期侦察与漏洞发现
- 漏洞赏金（Bug Bounty）的自动化资产测绘
- 企业安全团队的红队演练与暴露面排查
- 安全研究人员的方法论验证与效率提升

---

## 许可证与免责声明

本项目基于 **GNU Affero General Public License v3.0 (AGPL-3.0-only)** 开源，完整条款见 [LICENSE](LICENSE)。

```
Copyright (C) 2026 HiveHack <https://hivehack.io/>
```

AGPL-3.0 要点：

- 可自由使用、修改、分发，包括商业用途
- 分发或通过网络提供服务时，必须公开修改后的完整源码
- 衍生作品须采用相同许可证

如需在闭源商业产品中集成，请联系 <contact@hivehack.io> 获取商业授权。

---

<p align="center">
  <b>HiveHack 仅可用于已获得明确授权的安全测试活动。</b>
</p>

使用者需确保对所有测试目标拥有合法授权，并遵守所在地区的法律法规。未经授权对他人系统进行测试属于违法行为，由此产生的一切后果由使用者自行承担，与本项目及其贡献者无关。

---

## 贡献

欢迎提交 Issue 与 Pull Request。提交前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)；安全漏洞请按 [SECURITY.md](SECURITY.md) 私下报告，不要公开提 Issue。

<p align="center">
  <sub>Built for the offensive security community.</sub>
</p>
