# HiveHack 技术架构深度解析

## 1. 系统架构总体设计

### 1.1 分层架构

```
┌─────────────────────────────────────────────────────────┐
│                    用户交互层                             │
│  CLI/TUI  │  Web UI (SolidJS)  │  SDK (JavaScript)      │
└─────────────────────────────────────────────────────────┘
                          ↓
┌─────────────────────────────────────────────────────────┐
│                    通信层                                 │
│  HTTP / WebSocket / 事件流 (Hono + Bun)                 │
└─────────────────────────────────────────────────────────┘
                          ↓
┌─────────────────────────────────────────────────────────┐
│                    业务逻辑层                             │
│  Agent  │ Session  │ Tool  │ Provider  │ Permission      │
│  Config │ Storage  │ MCP   │ Plugin    │ Skill           │
└─────────────────────────────────────────────────────────┘
                          ↓
┌─────────────────────────────────────────────────────────┐
│                    基础设施层                             │
│  Database (Drizzle)  │  File System  │  Event Bus        │
│  LLM Providers       │  PTY Support  │  Auth             │
└─────────────────────────────────────────────────────────┘
```

### 1.2 核心模块关系图

```
┌──────────────────────────────────────────────────────────┐
│                      Server                               │
│  (packages/hivehack/src/server/server.ts)                │
└──────────────────────────────────────────────────────────┘
                          ↓
        ┌─────────────────┼─────────────────┐
        ↓                 ↓                 ↓
    ┌────────┐      ┌──────────┐      ┌─────────┐
    │ Routes │      │ Handlers │      │ Events  │
    └────────┘      └──────────┘      └─────────┘
        ↓                 ↓                 ↓
    ┌────────────────────────────────────────────┐
    │         Core Business Logic                │
    ├────────────────────────────────────────────┤
    │ Agent  │ Session  │ Tool  │ Provider       │
    │ Config │ Storage  │ MCP   │ Permission     │
    └────────────────────────────────────────────┘
        ↓                 ↓                 ↓
    ┌────────┐      ┌──────────┐      ┌─────────┐
    │Database│      │FileSystem│      │EventBus │
    └────────┘      └──────────┘      └─────────┘
```

---

## 2. 核心模块详细设计

### 2.1 Agent 模块 (`src/agent/`)

#### 职责
- Agent 定义与元数据管理
- Prompt 模板加载与管理
- Agent 选择与路由
- 多领域 Agent 支持

#### 关键数据结构
```typescript
namespace Agent {
  interface Info {
    name: string                    // Agent 名称
    description: string             // 描述
    mode: 'subagent' | 'primary' | 'all'  // 执行模式
    permission: PermissionAction    // 权限要求
    model: string                   // 使用的模型
    variant?: string                // 变体
    prompt: string                  // 系统 Prompt
    skills?: string[]               // 绑定的技能
    steps?: number                  // 最大执行步数
    temperature?: number            // 温度参数
    topP?: number                   // Top-P 参数
  }
}
```

#### 内置 Agent 分类

**主 Agent** (Primary):
- `hivehack` - 主控 Agent
- `general` - 通用 Agent
- `web-application` - Web 应用测试
- `cloud-security` - 云安全测试
- `internal-network` - 内网测试
- `mobile-application` - 移动应用测试

**漏洞子 Agent** (Subagent):
- `idor` - 不当访问控制
- `authz` - 授权绕过
- `mass-assignment` - 批量赋值
- `injection` - 注入攻击
- `authn` - 认证绕过
- `business-logic` - 业务逻辑漏洞
- `ssrf` - 服务端请求伪造
- `file-attacks` - 文件相关攻击

**编排 Agent** (Orchestrator):
- `proxy-analyzer` - 代理流量分析
- `web-proxy-agent` - Web 代理编排

#### Prompt 管理
- 每个 Agent 对应一个 Prompt 文件
- 支持 Prompt 版本管理
- 支持 Prompt 继承与组合
- 支持动态 Prompt 注入

### 2.2 Session 模块 (`src/session/`)

#### 职责
- 会话生命周期管理
- 消息流处理与存储
- 上下文管理与压缩
- 流式输出处理
- 会话状态同步

#### 会话状态机
```
创建 → 初始化 → 运行中 → 完成/错误 → 存档
  ↓                ↓
  └─── 暂停 ←─────┘
```

#### 消息类型
- `user` - 用户消息
- `assistant` - AI 响应
- `tool` - 工具调用
- `tool_result` - 工具结果
- `system` - 系统消息

#### 上下文管理
- 消息历史压缩
- 长上下文处理
- 相关性排序
- 优先级管理

### 2.3 Tool 模块 (`src/tool/`)

#### 职责
- 工具定义与注册
- 工具调用执行
- 权限检查与控制
- 结果处理与反馈

#### 工具来源
1. **内置工具** - 核心功能工具
2. **MCP 工具** - 通过 MCP 协议接入
3. **Bolt 工具** - 远程执行工具
4. **插件工具** - 通过插件系统扩展

#### 工具执行流程
```
工具调用请求
    ↓
权限检查 (Permission)
    ↓
参数验证 (Schema)
    ↓
执行工具
    ↓
结果处理
    ↓
返回结果
```

### 2.4 Provider 模块 (`src/provider/`)

#### 职责
- LLM 厂商适配
- 模型能力抽象
- 消息格式转换
- 调用参数标准化

#### Provider 架构
```
┌─────────────────────────────────────┐
│      统一 Provider 接口              │
│  (model, temperature, topP, etc)    │
└─────────────────────────────────────┘
        ↓
┌─────────────────────────────────────┐
│      厂商适配层                      │
├─────────────────────────────────────┤
│ Anthropic │ OpenAI │ Azure │ Google │
│ Groq      │ Mistral│ Bedrock│ ...   │
└─────────────────────────────────────┘
        ↓
┌─────────────────────────────────────┐
│      原生 SDK                        │
│  (@ai-sdk/*, 原生 API)              │
└─────────────────────────────────────┘
```

#### 支持的模型厂商
| 厂商 | 支持模型 | 特点 |
|------|---------|------|
| Anthropic | Claude 3.x | 强上下文理解 |
| OpenAI | GPT-4, GPT-3.5 | 通用能力强 |
| Azure | OpenAI 模型 | 企业部署 |
| Google | Gemini | 多模态 |
| Groq | LLaMA, Mixtral | 推理快 |
| Mistral | Mistral 系列 | 开源友好 |
| Bedrock | 多厂商模型 | AWS 集成 |
| OpenRouter | 聚合模型 | 模型丰富 |

### 2.5 Config 模块 (`src/config/`)

#### 配置优先级 (从低到高)
```
1. 内置默认配置
   ↓
2. 远程 .well-known/hivehack
   ↓
3. 全局用户配置 (~/.hivehack/)
   ↓
4. 项目配置 (hivehack.json/jsonc)
   ↓
5. .hivehack/ 目录配置
   ↓
6. 环境变量 (HIVEHACK_CONFIG_CONTENT)
   ↓
7. 企业托管配置 (最高优先级)
```

#### 配置文件结构
```json
{
  "agents": {
    "default": "hivehack",
    "custom": [...]
  },
  "providers": {
    "anthropic": { "apiKey": "..." },
    "openai": { "apiKey": "..." }
  },
  "permissions": {
    "tool_execution": "ask",
    "file_access": "allow"
  },
  "skills": [...],
  "plugins": [...],
  "commands": [...]
}
```

#### .hivehack/ 目录结构
```
.hivehack/
├── agents/
│   ├── custom-agent.json
│   └── ...
├── commands/
│   ├── custom-cmd.ts
│   └── ...
├── plugins/
│   ├── plugin-1/
│   └── ...
├── config.json
└── package.json
```

### 2.6 Permission 模块 (`src/permission/`)

#### 权限模型
```typescript
type PermissionAction = 'ask' | 'allow' | 'deny'

interface PermissionRule {
  action: string              // 操作类型
  resource: string            // 资源
  permission: PermissionAction
  conditions?: Record<string, any>
}
```

#### 权限检查流程
```
权限请求
    ↓
查询权限规则
    ↓
┌─────────────────────┐
│ ask   → 询问用户    │
│ allow → 直接允许    │
│ deny  → 拒绝执行    │
└─────────────────────┘
    ↓
返回决策结果
```

#### 权限应用场景
- 工具调用权限
- 文件访问权限
- 配置修改权限
- 远程执行权限
- 数据导出权限

### 2.7 MCP 模块 (`src/mcp/`)

#### 职责
- MCP 协议实现
- 工具发现与注册
- 工具调用转发
- 生命周期管理

#### MCP 集成流程
```
MCP Server 配置
    ↓
启动 MCP 连接
    ↓
发现可用工具
    ↓
注册到工具系统
    ↓
工具调用时转发
    ↓
返回执行结果
```

### 2.8 Storage 模块 (`src/storage/`)

#### 职责
- 数据库连接管理
- 数据持久化
- 迁移管理
- 查询优化

#### 数据库表
- `session` - 会话记录
- `message` - 消息历史
- `vulnerability` - 漏洞数据
- `request` - HTTP 请求
- `response` - HTTP 响应
- `credential` - 凭据信息
- `web_proxy` - Web 代理流量
- `site_tree` - 站点树结构

---

## 3. 通信协议与 API 设计

### 3.1 HTTP API 设计

#### 基础信息
- **基础 URL**: `http://localhost:4096`
- **认证**: Basic Auth (远程) / 本地信任
- **格式**: JSON
- **超时**: 可配置

#### API 路由分类

**Session API** (`/api/session/*`)
```
POST   /api/session/create          创建会话
GET    /api/session/:id             获取会话
POST   /api/session/:id/message     发送消息
GET    /api/session/:id/stream      流式获取消息
DELETE /api/session/:id             删除会话
```

**File API** (`/api/file/*`)
```
GET    /api/file/read               读取文件
POST   /api/file/write              写入文件
GET    /api/file/list               列表文件
```

**PTY API** (`/api/pty/*`)
```
POST   /api/pty/create              创建终端
POST   /api/pty/:id/input           发送输入
GET    /api/pty/:id/output          获取输出
```

**Provider API** (`/api/provider/*`)
```
GET    /api/provider/list           列表提供商
POST   /api/provider/config         配置提供商
GET    /api/provider/models         列表模型
```

**Config API** (`/api/config/*`)
```
GET    /api/config                  获取配置
POST   /api/config                  更新配置
```

**MCP API** (`/api/mcp/*`)
```
GET    /api/mcp/servers             列表 MCP 服务
POST   /api/mcp/servers             启动 MCP 服务
GET    /api/mcp/tools               列表 MCP 工具
```

### 3.2 WebSocket 事件流

#### 事件类型
```typescript
type ServerEvent = 
  | { type: 'session:created'; data: Session }
  | { type: 'session:updated'; data: Session }
  | { type: 'message:added'; data: Message }
  | { type: 'message:updated'; data: Message }
  | { type: 'tool:called'; data: ToolCall }
  | { type: 'tool:result'; data: ToolResult }
  | { type: 'error'; data: Error }
  | { type: 'notification'; data: Notification }
```

#### 事件流处理
```
WebSocket 连接
    ↓
订阅事件类型
    ↓
接收事件流
    ↓
┌──────────────────────┐
│ 事件队列             │
│ 缓冲 → 合并 → 节流   │
└──────────────────────┘
    ↓
前端状态更新
    ↓
UI 增量渲染
```

---

## 4. 前端架构详解

### 4.1 SolidJS 应用结构

#### 应用启动流程
```
entry.tsx
    ↓
初始化 Platform
    ↓
AppBaseProviders
    ↓
app.tsx (应用壳层)
    ↓
多层 Provider 注入
    ↓
路由系统
    ↓
页面组件渲染
```

#### Provider 层次结构
```
AppBaseProviders
├── SettingsProvider
│   └── 用户设置管理
├── PermissionProvider
│   └── 权限决策
├── LayoutProvider
│   └── 布局状态
├── NotificationProvider
│   └── 通知系统
├── ModelsProvider
│   └── 模型列表
├── CommandProvider
│   └── 命令系统
├── HighlightsProvider
│   └── 代码高亮
├── TerminalProvider
│   └── 终端支持
├── FileProvider
│   └── 文件管理
├── PromptProvider
│   └── Prompt 管理
├── CommentsProvider
│   └── 评论系统
├── GlobalSDKProvider
│   └── SDK 连接
├── ServerProvider
│   └── Server 状态
└── LanguageProvider
    └── 国际化
```

### 4.2 GlobalSDKProvider 设计

#### 职责
- 创建全局 HiveHackClient
- 维护事件发射器
- 处理事件队列与缓冲
- 实现事件合并与节流

#### 事件处理流程
```
后端事件流
    ↓
事件队列
    ↓
┌─────────────────────┐
│ 事件合并 (Coalesce) │
│ - Session 状态      │
│ - LSP 更新          │
│ - 消息片段          │
└─────────────────────┘
    ↓
节流处理
    ↓
前端状态更新
    ↓
UI 增量渲染
```

### 4.3 路由系统

#### 主要路由
```
/                    → Home 页面
/session/:id         → 会话页面
/directory/:path     → 目录布局
/settings            → 设置页面
/models              → 模型管理
/permissions         → 权限管理
```

### 4.4 UI 组件体系

#### 共享组件库 (@hivehack-io/ui)
- 基础组件 (Button, Input, etc)
- 布局组件 (Sidebar, Panel, etc)
- 数据展示 (Table, List, etc)
- 代码展示 (Code, Diff, etc)
- Markdown 渲染
- 主题系统

---

## 5. 数据流与状态管理

### 5.1 用户交互数据流

```
用户操作
    ↓
事件处理器
    ↓
SDK 调用
    ↓
HTTP 请求
    ↓
Server 处理
    ↓
业务逻辑执行
    ↓
事件发布
    ↓
WebSocket 推送
    ↓
前端事件处理
    ↓
状态更新
    ↓
UI 重新渲染
```

### 5.2 Agent 执行数据流

```
用户消息
    ↓
Session 接收
    ↓
Agent 选择
    ↓
Prompt 构建
    ↓
Provider 调用
    ↓
LLM 推理
    ↓
┌──────────────────┐
│ 工具调用检测     │
│ ↓               │
│ 权限检查         │
│ ↓               │
│ 工具执行         │
│ ↓               │
│ 结果反馈         │
└──────────────────┘
    ↓
流式消息返回
    ↓
Session 存储
    ↓
事件推送
    ↓
前端渲染
```

### 5.3 状态一致性保证

#### 前后端同步机制
1. **乐观更新** - 前端立即更新
2. **服务端确认** - 后端验证
3. **冲突解决** - 服务端优先
4. **重新同步** - 必要时重新获取

#### 事件驱动的一致性
- 所有状态变化都通过事件
- 事件是单一事实来源
- 前端通过事件重放保证一致性

---

## 6. 扩展系统设计

### 6.1 MCP 扩展

#### 集成点
```
MCP Server
    ↓
工具发现
    ↓
工具注册
    ↓
工具调用
    ↓
结果返回
```

### 6.2 Plugin 扩展

#### 生命周期
```
加载 → 初始化 → 激活 → 运行 → 停用 → 卸载
```

#### 扩展点
- 命令扩展
- 工具扩展
- 事件监听
- UI 组件

### 6.3 Skill 扩展

#### 技能定义
```json
{
  "name": "skill-name",
  "description": "...",
  "version": "1.0.0",
  "tools": [...],
  "prompts": [...]
}
```

#### 技能加载
```
技能目录
    ↓
发现技能
    ↓
验证签名
    ↓
加载定义
    ↓
注册工具
    ↓
绑定到 Agent
```

---

## 7. 安全设计

### 7.1 认证与授权

#### 本地访问
- 环回地址 (127.0.0.1) 信任放行
- 无需认证

#### 远程访问
- Basic Auth 认证
- 密码保护 (HIVEHACK_SERVER_PASSWORD)
- 路径级别的特殊放行

### 7.2 权限控制

#### 权限决策
```
权限请求
    ↓
查询规则
    ↓
┌──────────────────┐
│ ask   → 用户确认 │
│ allow → 直接允许 │
│ deny  → 拒绝执行 │
└──────────────────┘
    ↓
执行决策
```

### 7.3 工具调用安全

#### 工具执行前检查
1. 权限检查
2. 参数验证
3. 资源限制
4. 审计日志

---

## 8. 性能优化

### 8.1 前端优化

#### 事件合并 (Coalescing)
- 高频事件合并
- 避免 UI 抖动
- 减少重新渲染

#### 增量渲染
- 只更新变化部分
- 虚拟滚动
- 懒加载

#### 状态管理优化
- 细粒度响应性 (SolidJS)
- 自动依赖追踪
- 高效 DOM 更新

### 8.2 后端优化

#### 数据库优化
- 查询优化
- 索引管理
- 连接池

#### 流式处理
- 流式消息返回
- 避免内存溢出
- 实时反馈

### 8.3 网络优化

#### 压缩
- 响应压缩
- 请求压缩

#### 缓存
- HTTP 缓存
- 本地缓存
- CDN 缓存

---

## 9. 部署架构

### 9.1 本地部署

```
用户机器
├── CLI / TUI
├── Server (localhost:4096)
└── Web UI (localhost:5173)
```

### 9.2 远程部署

```
用户机器          服务器
├── Web UI  ←→  Server
└── SDK     ←→  API
```

### 9.3 企业部署

```
企业网络
├── 配置管理中心
├── 多个 Server 实例
├── 负载均衡
├── 数据库集群
└── 监控系统
```

---

## 10. 关键设计决策

### 10.1 为什么选择 Bun?
- 快速启动
- 内置 TypeScript 支持
- 优秀的性能
- 现代化的 API

### 10.2 为什么选择 SolidJS?
- 细粒度响应性
- 小包体积
- 高性能
- 易于学习

### 10.3 为什么选择 Hono?
- 轻量级
- 高性能
- 类型安全
- 易于扩展

### 10.4 为什么采用 Provider 驱动的状态管理?
- 清晰的依赖关系
- 易于测试
- 易于扩展
- 避免全局状态污染

### 10.5 为什么采用事件驱动架构?
- 解耦前后端
- 支持实时更新
- 易于扩展
- 支持多客户端

---

## 总结

HiveHack 的技术架构体现了以下特点：

✅ **清晰的分层设计** - 从 UI 到数据库的完整分层  
✅ **事件驱动的通信** - 实时、高效、可扩展  
✅ **灵活的扩展系统** - MCP、Plugin、Skill 多扩展点  
✅ **完整的权限体系** - 从工具到文件的全面控制  
✅ **高效的前端架构** - SolidJS 细粒度响应性  
✅ **成熟的配置管理** - 多级覆盖、企业支持  
✅ **安全的远程访问** - 认证、授权、审计  

这是一个**产品化程度高、工程分层清晰、扩展能力强**的 AI Agent 平台。
