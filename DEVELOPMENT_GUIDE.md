# HiveHack 开发指南

## 1. 快速开始

### 1.1 环境要求

```bash
# 必需
- Bun 1.3.9+
- Node.js 22+ (某些工具需要)
- Git

# 可选
- Docker (容器部署)
- Cloudflare Tunnel (远程访问)
```

### 1.2 安装与启动

```bash
# 克隆仓库
git clone https://github.com/hivehack-org/hivehack.git
cd hivehack

# 安装依赖
bun install

# 启动开发服务
bun run dev              # 启动核心 CLI/Server
bun run dev:web         # 启动 Web UI
bun run dev:desktop     # 启动桌面应用

# 类型检查
bun run typecheck

# 构建
bun run build:desktop
bun run build:desktop:win
```

### 1.3 项目结构速览

```
hivehack/
├── packages/
│   ├── hivehack/        ← 核心后端 (优先关注)
│   ├── app/             ← Web 前端
│   ├── sdk/js/          ← JavaScript SDK
│   ├── ui/              ← 共享组件库
│   └── [其他包]
├── .hivehack/           ← 技能与配置
├── docs/                ← 文档
├── scripts/             ← 构建脚本
└── package.json         ← 工作区配置
```

---

## 2. 核心开发任务

### 2.1 添加新的 Agent

#### 步骤 1: 创建 Agent 定义

文件: `packages/hivehack/src/agent/agents/my-agent.ts`

```typescript
export const myAgent = {
  name: "my-agent",
  description: "My custom agent",
  mode: "primary" as const,
  permission: "ask" as const,
  model: "claude-3-5-sonnet-20241022",
  prompt: `You are a specialized security agent...`,
  skills: ["skill-1", "skill-2"],
  steps: 10,
  temperature: 0.7,
  topP: 0.9,
}
```

#### 步骤 2: 注册 Agent

文件: `packages/hivehack/src/agent/agent.ts`

```typescript
// 在 Agent.list() 中添加
const agents = [
  // ... 现有 agents
  myAgent,
]
```

#### 步骤 3: 创建 Prompt 文件

文件: `packages/hivehack/src/agent/prompts/my-agent.md`

```markdown
# My Agent Prompt

You are a specialized security testing agent focused on...

## Capabilities
- ...

## Instructions
1. ...
2. ...
```

#### 步骤 4: 测试

```bash
# 通过 CLI 测试
bun run dev run --agent my-agent "test message"

# 通过 Web UI 测试
bun run dev:web
# 在 Web UI 中选择 my-agent
```

### 2.2 添加新的工具

#### 步骤 1: 定义工具

文件: `packages/hivehack/src/tool/tools/my-tool.ts`

```typescript
import { z } from "zod"

export const myTool = {
  name: "my_tool",
  description: "Description of my tool",
  input: z.object({
    param1: z.string().describe("Parameter 1"),
    param2: z.number().describe("Parameter 2"),
  }),
  execute: async (input: { param1: string; param2: number }) => {
    // 实现工具逻辑
    return {
      success: true,
      result: "...",
    }
  },
}
```

#### 步骤 2: 注册工具

文件: `packages/hivehack/src/tool/index.ts`

```typescript
// 在工具列表中添加
export const tools = [
  // ... 现有工具
  myTool,
]
```

#### 步骤 3: 添加权限规则

文件: `packages/hivehack/src/permission/rules.ts`

```typescript
{
  action: "tool:execute",
  resource: "my_tool",
  permission: "ask", // 或 "allow" / "deny"
}
```

#### 步骤 4: 测试

```bash
# 通过 CLI 测试
bun run dev run --tool my_tool --input '{"param1":"value","param2":123}'

# 通过 Agent 测试
# Agent 会自动发现并使用该工具
```

### 2.3 添加新的 Provider (LLM 厂商)

#### 步骤 1: 创建 Provider 适配器

文件: `packages/hivehack/src/provider/providers/my-provider.ts`

```typescript
import { LanguageModel } from "ai"

export const myProvider = {
  id: "my-provider",
  name: "My Provider",
  models: [
    { id: "model-1", name: "Model 1" },
    { id: "model-2", name: "Model 2" },
  ],
  
  createModel: (apiKey: string, modelId: string): LanguageModel => {
    // 返回 ai SDK 兼容的模型实例
    return createLanguageModel({
      // 配置
    })
  },
  
  validateConfig: (config: any) => {
    // 验证配置
    return config.apiKey ? null : "API key required"
  },
}
```

#### 步骤 2: 注册 Provider

文件: `packages/hivehack/src/provider/index.ts`

```typescript
export const providers = [
  // ... 现有 providers
  myProvider,
]
```

#### 步骤 3: 添加配置支持

文件: `packages/hivehack/src/config/config.ts`

```typescript
// 在配置 schema 中添加
providers: {
  "my-provider": {
    apiKey: z.string(),
    // 其他配置
  },
}
```

#### 步骤 4: 测试

```bash
# 配置 API Key
export HIVEHACK_CONFIG_CONTENT='{"providers":{"my-provider":{"apiKey":"..."}}}'

# 测试
bun run dev run --provider my-provider --model model-1 "test"
```

### 2.4 添加新的 API 路由

#### 步骤 1: 创建路由处理器

文件: `packages/hivehack/src/server/routes/my-route.ts`

```typescript
import { Hono } from "hono"
import { z } from "zod"

export const myRoute = new Hono()

// GET /api/my-route/status
myRoute.get("/status", async (c) => {
  return c.json({ status: "ok" })
})

// POST /api/my-route/action
myRoute.post("/action", async (c) => {
  const body = await c.req.json()
  
  // 验证输入
  const schema = z.object({
    param: z.string(),
  })
  
  const input = schema.parse(body)
  
  // 执行业务逻辑
  const result = await doSomething(input)
  
  return c.json(result)
})
```

#### 步骤 2: 注册路由

文件: `packages/hivehack/src/server/server.ts`

```typescript
// 在 Server 初始化中添加
app.route("/api/my-route", myRoute)
```

#### 步骤 3: 测试

```bash
# 启动 Server
bun run dev

# 测试 API
curl http://localhost:4096/api/my-route/status
curl -X POST http://localhost:4096/api/my-route/action -d '{"param":"value"}'
```

### 2.5 添加新的前端页面

#### 步骤 1: 创建页面组件

文件: `packages/app/src/pages/my-page.tsx`

```typescript
import { createSignal } from "solid-js"

export default function MyPage() {
  const [count, setCount] = createSignal(0)
  
  return (
    <div class="p-4">
      <h1>My Page</h1>
      <p>Count: {count()}</p>
      <button onClick={() => setCount(count() + 1)}>
        Increment
      </button>
    </div>
  )
}
```

#### 步骤 2: 添加路由

文件: `packages/app/src/app.tsx`

```typescript
import { Route } from "@solidjs/router"
import MyPage from "./pages/my-page"

// 在路由中添加
<Route path="/my-page" component={MyPage} />
```

#### 步骤 3: 添加导航链接

文件: `packages/app/src/components/navigation.tsx`

```typescript
<a href="/my-page">My Page</a>
```

#### 步骤 4: 测试

```bash
bun run dev:web
# 访问 http://localhost:5173/my-page
```

### 2.6 添加新的 Skill

#### 步骤 1: 创建 Skill 目录

```bash
mkdir -p .hivehack/skill/my-skill
cd .hivehack/skill/my-skill
```

#### 步骤 2: 创建 Skill 定义

文件: `.hivehack/skill/my-skill/SKILL.md`

```markdown
# My Skill

## Description
This skill provides...

## Tools
- tool_1
- tool_2

## Usage
Use this skill for...
```

#### 步骤 3: 创建工具定义

文件: `.hivehack/skill/my-skill/tools.json`

```json
{
  "tools": [
    {
      "name": "tool_1",
      "description": "...",
      "input": {...}
    }
  ]
}
```

#### 步骤 4: 注册 Skill

文件: `.hivehack/skill/index.json`

```json
{
  "skills": [
    {
      "name": "my-skill",
      "path": "./my-skill"
    }
  ]
}
```

---

## 3. 常见开发场景

### 3.1 调试 Agent 执行

```bash
# 启用详细日志
export HIVEHACK_VERBOSE=1

# 运行 Agent
bun run dev run --agent my-agent "test message"

# 查看日志
tail -f hivehack.log
```

### 3.2 调试前端

```bash
# 启动 Web UI 开发服务
bun run dev:web

# 打开浏览器开发者工具
# F12 → Console / Network / Elements

# 热重载会自动应用更改
```

### 3.3 调试 API

```bash
# 启动 Server
bun run dev

# 使用 curl 测试
curl -X POST http://localhost:4096/api/session/create \
  -H "Content-Type: application/json" \
  -d '{"name":"test"}'

# 或使用 Postman
# 导入 packages/hivehack/postman/hivehack-session-api.postman_collection.json
```

### 3.4 运行测试

```bash
# 运行所有测试
cd packages/hivehack
bun test

# 运行特定测试
bun test test/agent/agent.test.ts

# 监视模式
bun test --watch
```

### 3.5 类型检查

```bash
# 全局类型检查
bun run typecheck

# 特定包
cd packages/hivehack
bun tsc --noEmit
```

---

## 4. 代码风格与规范

### 4.1 遵循 AGENTS.md 规范

项目有明确的代码风格指南，位于 `AGENTS.md`:

```typescript
// ✅ 好的做法
const foo = 1
function journal(dir: string) {}
const journal = await Bun.file(path.join(dir, "journal.json")).json()
obj.a
obj.b
const foo = condition ? 1 : 2
function foo() {
  if (condition) return 1
  return 2
}

// ❌ 避免
const fooBar = 1
function prepareJournal(dir: string) {}
const journalPath = path.join(dir, "journal.json")
const journal = await Bun.file(journalPath).json()
const { a, b } = obj
let foo
if (condition) foo = 1
else foo = 2
function foo() {
  if (condition) return 1
  else return 2
}
```

### 4.2 TypeScript 最佳实践

```typescript
// 避免 any 类型
// ❌ const data: any = ...
// ✅ const data: MyType = ...

// 依赖类型推断
// ❌ const foo: string = "bar"
// ✅ const foo = "bar"

// 使用类型守卫
// ✅ if (typeof x === "string") { ... }
// ✅ if (x instanceof MyClass) { ... }
```

### 4.3 Drizzle Schema 规范

```typescript
// ✅ 使用 snake_case 字段名
const table = sqliteTable("session", {
  id: text().primaryKey(),
  project_id: text().notNull(),
  created_at: integer().notNull(),
})

// ❌ 避免
const table = sqliteTable("session", {
  id: text("id").primaryKey(),
  projectID: text("project_id").notNull(),
  createdAt: integer("created_at").notNull(),
})
```

---

## 5. 提交与 PR 流程

### 5.1 分支管理

```bash
# 默认分支是 dev
git checkout dev
git pull origin dev

# 创建功能分支
git checkout -b feature/my-feature

# 提交更改
git add .
git commit -m "feat: add my feature"

# 推送到远程
git push -u origin feature/my-feature
```

### 5.2 PR 标准

- **标题**: 简洁，< 70 字符
- **描述**: 包含变更摘要、测试内容、阻塞功能
- **分支**: 推送到新分支，不直接推送到 main/dev
- **测试**: 确保所有测试通过

### 5.3 提交信息规范

```
feat: add new feature
fix: fix bug
docs: update documentation
style: code style changes
refactor: refactor code
test: add tests
chore: maintenance tasks
```

---

## 6. 常见问题

### Q1: 如何添加新的 LLM 模型?

A: 在 `packages/hivehack/src/provider/` 中添加新的 Provider 适配器，或在现有 Provider 中添加新模型。

### Q2: 如何自定义 Agent Prompt?

A: 编辑 `packages/hivehack/src/agent/prompts/` 中的对应文件，或在 `.hivehack/agents/` 中创建自定义 Agent。

### Q3: 如何添加权限规则?

A: 在 `packages/hivehack/src/permission/rules.ts` 中添加规则，或在 `hivehack.json` 配置文件中定义。

### Q4: 如何调试 WebSocket 连接?

A: 在浏览器开发者工具中查看 Network 标签，过滤 WS 连接。

### Q5: 如何扩展前端 UI?

A: 在 `packages/ui/` 中添加新组件，或在 `packages/app/src/components/` 中创建页面特定组件。

---

## 7. 性能优化建议

### 7.1 后端优化

```typescript
// ✅ 使用流式处理大数据
for await (const chunk of largeData) {
  yield chunk
}

// ✅ 使用数据库查询优化
const result = await db.query.optimized()

// ✅ 缓存频繁访问的数据
const cached = cache.get(key) ?? (cache.set(key, compute()), compute())
```

### 7.2 前端优化

```typescript
// ✅ 使用虚拟滚动处理大列表
<Virtualized items={items} />

// ✅ 使用 createMemo 缓存计算结果
const computed = createMemo(() => expensiveComputation())

// ✅ 使用 lazy 加载组件
const LazyComponent = lazy(() => import("./component"))
```

---

## 8. 部署指南

### 8.1 本地部署

```bash
# 构建
bun run build:desktop

# 运行
./dist/hivehack-linux-x64/hivehack serve
```

### 8.2 Docker 部署

```dockerfile
FROM oven/bun:latest

WORKDIR /app
COPY . .

RUN bun install
RUN bun run build:desktop

EXPOSE 4096
CMD ["./dist/hivehack-linux-x64/hivehack", "serve"]
```

### 8.3 远程部署

```bash
# 启动 Server
HIVEHACK_SERVER_PASSWORD=secure_password \
  hivehack serve --host 0.0.0.0 --port 4096

# 通过 Cloudflare Tunnel 暴露
cloudflare-tunnel run --url http://localhost:4096
```

---

## 9. 资源与参考

### 官方文档
- [README.md](./README.md) - 项目概述
- [AGENTS.md](./AGENTS.md) - 代码风格指南
- [架构深度解析](./docs/ARCHITECTURE_DEEP_DIVE.md) - 模块设计与数据流

### 技术栈文档
- [Bun 文档](https://bun.sh)
- [SolidJS 文档](https://docs.solidjs.com)
- [Hono 文档](https://hono.dev)
- [Drizzle ORM 文档](https://orm.drizzle.team)
- [Zod 文档](https://zod.dev)

### 相关项目
- [ai SDK](https://github.com/vercel/ai)
- [MCP 规范](https://modelcontextprotocol.io)

---

## 10. 获取帮助

- 📖 查看项目文档
- 🐛 提交 Issue
- 💬 参与讨论
- 🤝 提交 PR

祝你开发愉快！
