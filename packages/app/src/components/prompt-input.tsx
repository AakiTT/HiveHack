import { useFilteredList } from "@hivehack-io/ui/hooks"
import { createEffect, on, Component, Show, For, onCleanup, Switch, Match, createMemo, createSignal, createResource } from "solid-js"
import { createStore } from "solid-js/store"
import { createFocusSignal } from "@solid-primitives/active-element"
import { useLocal } from "@/context/local"
import { useFile } from "@/context/file"
import {
  ContentPart,
  DEFAULT_PROMPT,
  isPromptEqual,
  Prompt,
  usePrompt,
  ImageAttachmentPart,
  AgentPart,
  FileAttachmentPart,
} from "@/context/prompt"
import { useLayout } from "@/context/layout"
import { useSDK } from "@/context/sdk"
import { useGlobalSDK } from "@/context/global-sdk"
import { useParams } from "@solidjs/router"
import { useSync } from "@/context/sync"
import { useComments } from "@/context/comments"
import { useServer } from "@/context/server"
import { authHeaders } from "@/utils/server"
import { Identifier } from "@/utils/id"
import { Button } from "@hivehack-io/ui/button"
import { Icon } from "@hivehack-io/ui/icon"
import { ProviderIcon } from "@hivehack-io/ui/provider-icon"
import type { IconName } from "@hivehack-io/ui/icons/provider"
import { agentColor } from "@/utils/agent"
import { Tooltip, TooltipKeybind } from "@hivehack-io/ui/tooltip"
import { IconButton } from "@hivehack-io/ui/icon-button"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { DropdownMenu } from "@hivehack-io/ui/dropdown-menu"
import { ContextMenu } from "@hivehack-io/ui/context-menu"
import { showToast } from "@hivehack-io/ui/toast"
import { ModelSelectorPopover } from "@/components/dialog-select-model"
import { DialogSelectModelUnpaid } from "@/components/dialog-select-model-unpaid"
import { DialogSelectAgent } from "@/components/dialog-select-agent"
import { useProviders } from "@/hooks/use-providers"
import { useCommand } from "@/context/command"
import { Persist, persisted } from "@/utils/persist"
import { SessionContextUsage } from "@/components/session-context-usage"
import { usePermission } from "@/context/permission"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { createTextFragment, getCursorPosition, setCursorPosition, setRangeEdge } from "./prompt-input/editor-dom"
import { createPromptAttachments, ACCEPTED_FILE_TYPES } from "./prompt-input/attachments"
import {
  canNavigateHistoryAtCursor,
  navigatePromptHistory,
  prependHistoryEntry,
  promptLength,
} from "./prompt-input/history"
import { createPromptSubmit } from "./prompt-input/submit"
import { buildRequestParts } from "./prompt-input/build-request-parts"
import { PromptPopover, type AtOption, type SlashCommand } from "./prompt-input/slash-popover"
import { PromptContextItems } from "./prompt-input/context-items"
import { PromptImageAttachments } from "./prompt-input/image-attachments"
import { PromptDragOverlay } from "./prompt-input/drag-overlay"
import { promptPlaceholder } from "./prompt-input/placeholder"
import { SkillSelector } from "./prompt-input/skill-selector"
import { SkillChips } from "./prompt-input/skill-chips"
import { ImagePreview } from "@hivehack-io/ui/image-preview"
import { sessionWorking } from "@/pages/session/session-prompt-helpers"

interface PromptInputProps {
  class?: string
  ref?: (el: HTMLDivElement) => void
  newSessionWorktree?: string
  onNewSessionWorktreeReset?: () => void
  onSubmit?: () => void
}

const EXAMPLES = [
  "prompt.example.1",
  "prompt.example.2",
  "prompt.example.3",
  "prompt.example.4",
  "prompt.example.5",
  "prompt.example.6",
  "prompt.example.7",
  "prompt.example.8",
  "prompt.example.9",
  "prompt.example.10",
  "prompt.example.11",
  "prompt.example.12",
  "prompt.example.13",
  "prompt.example.14",
  "prompt.example.15",
  "prompt.example.16",
  "prompt.example.17",
  "prompt.example.18",
  "prompt.example.19",
  "prompt.example.20",
  "prompt.example.21",
  "prompt.example.22",
  "prompt.example.23",
  "prompt.example.24",
  "prompt.example.25",
] as const

const TEMPLATES = [
  {
    label: "漏洞挖掘",
    text: "请对当前目标进行系统性的漏洞挖掘，重点关注 OWASP Top 10、业务逻辑漏洞、注入、越权、文件操作等高风险问题。输出详细的漏洞描述、利用条件、风险等级和修复建议。",
  },
  {
    label: "越权测试",
    text: "请针对当前接口/功能进行越权访问测试，包括水平越权、垂直越权、未授权访问、IDOR 等场景。列出测试步骤、发现的越权点、影响范围和修复建议。",
  },
  {
    label: "渗透范围",
    text: "请根据当前项目信息，梳理并明确本次渗透测试的范围，包括目标域名、IP、端口、应用功能、用户角色、测试边界和排除项。输出结构化的范围说明。",
  },
  {
    label: "信息收集",
    text: "请对目标进行全面的信息收集，包括子域名、端口服务、Web 指纹、目录文件、API 接口、员工信息、历史漏洞和公开情报。汇总收集结果并提供后续测试建议。",
  },
  {
    label: "漏洞验证",
    text: "请对当前发现的疑似漏洞进行验证，给出验证思路、POC、实际测试结果、影响评估和复现条件。",
  },
  {
    label: "深度利用",
    text: "基于当前已发现的漏洞进行深度利用，证明漏洞的实际危害。请制定利用链思路，尝试权限提升、越权漏洞测试、敏感数据访问、命令执行、横向移动等后续攻击步骤，记录完整的操作过程、实际回显、成功利用的条件以及造成的业务影响，并给出修复优先级建议。",
  },
  {
    label: "切换其他攻击方向",
    text: "请暂停当前攻击路径，从新的攻击方向（如身份认证、会话管理、业务逻辑、API 安全、敏感信息泄露、配置缺陷等）重新审视目标，分析可能遗漏的攻击面。",
  },
  {
    label: "SRC 漏洞挖掘",
    text: "以 SRC（安全应急响应中心）漏洞提交标准，对当前目标进行深度漏洞挖掘。优先关注可证明实际危害、可复现、影响范围明确的高危漏洞，输出符合 SRC 提交格式的标题、漏洞描述、复现步骤、证明截图建议和修复方案。",
  },
  {
    label: "JS 接口未授权",
    text: "深入分析且全面挖掘目标前端 JS 文件（若存在Sourcemap需要进行还原源码），提取隐藏接口、API 端点、URL、调试接口、敏感参数和硬编码信息。重点对这些接口进行未授权访问测试（需要构造接口对应的请求参数不可遗漏），判断是否存在未授权调用、越权访问或敏感数据泄露。",
  },
  {
    label: "API 安全测试",
    text: "对当前 API 进行安全测试，重点关注认证绕过、未授权访问、IDOR、敏感参数篡改、批量操作、速率限制、错误信息泄露、GraphQL/Swagger 接口暴露等问题。输出每个发现的风险等级和修复建议。",
  },
  {
    label: "业务逻辑漏洞",
    text: "针对当前业务流程（注册、登录、下单、支付、积分、提现、权限变更等）进行逻辑漏洞挖掘，重点关注条件竞争、状态机绕过、金额篡改、次数限制绕过、验证码绕过等场景。",
  },
  {
    label: "认证与会话",
    text: "对当前目标的认证与会话机制进行测试，包括弱口令、爆破、验证码绕过、JWT/Session 伪造、Cookie 安全性、登录态劫持、多因素认证绕过、密码重置逻辑缺陷等。",
  },
  {
    label: "敏感信息泄露",
    text: "全面排查目标在响应包、JS、源码、日志、接口、配置文件、GitHub、搜索引擎缓存等位置的敏感信息泄露，包括 API 密钥、数据库连接串、内部域名、员工信息、用户隐私数据等。",
  },
  {
    label: "限定范围测试",
    text: "只对该 URL 下进行漏洞挖掘，无需进行端口扫描、漏洞扫描、子域名扫描。请深入挖掘 JS 并提取接口，重点进行接口未授权测试。输出发现的接口、测试方法和结果。",
  },
  {
    label: "登录后越权挖掘",
    text: "针对前后端分离站点登录后的数据包进行越权漏洞挖掘。提取并分析所有经过认证的 API 请求，重点测试：水平越权（替换用户 ID/订单号等参数）、垂直越权（普通用户越权至管理员接口）、IDOR、功能级权限绕过。对每个接口给出测试方法、参数替换思路、实际响应差异。",
  },
  {
    label: "接口参数 Fuzz",
    text: "对目标接口的请求参数进行系统化 Fuzz 测试，包括 GET/POST/PUT/DELETE/JSON/Form 等数据类型。",
  },
  {
    label: "JWT 令牌测试",
    text: "对当前目标的 JWT/Token 认证机制进行安全测试，包括：算法混淆攻击（alg=none/RS256→HS256）、密钥暴力破解/弱密钥、签名绕过、Payload 篡改（权限提升/用户切换）、Token 过期与刷新逻辑、Session 固定、Cookie/LocalStorage 存储安全性。输出每个测试项的方法、结果和修复建议。",
  },
  {
    label: "后端 API 越权",
    text: "深入分析目标后端 API 的认证与授权逻辑，挖掘目标系统的JS并提取接口、敏感信息等，针对每个需要登录态的接口进行越权测试。重点测试可以造成越权敏感信息泄露的场景。",
  },
  {
    label: "GraphQL 接口测试",
    text: "对目标 GraphQL 接口进行安全测试，包括：内省查询获取完整 Schema、敏感查询/变更操作越权、深度递归/复杂查询导致 DoS、批量查询、字段建议猜测、未授权访问、错误信息泄露。优先获取并分析 Schema，针对 Mutation 和 Query 分别设计认证绕过与越权测试用例。",
  },
  {
    label: "Swagger/文档接口测试",
    text: "发现目标 Swagger/OpenAPI/Apifox/YApi 等接口文档，提取所有端点和参数定义。结合认证状态对每个接口进行未授权访问、越权调用、参数边界测试。重点检查文档中标记为内部/管理/调试的接口，以及未在业务前端中调用的隐藏接口。",
  },
  {
    label: "资产信息收集全流程",
    text: "对当前目标进行系统性资产信息收集，核心是“把种子展开成攻击面网络”——扫到的域名/IP/端口只是种子，真正值钱的暴露面在种子背后展开的一整张网里。按以下流程展开：【一、种子展开】不把目标当孤立点，依次梳理：网关/反代类型（Nginx/Kong/APISIX/Spring Gateway）及后面微服务清单、各微服务管理端点（actuator/pprof/metrics/swagger）、依赖中间件（注册中心 Nacos/Eureka/Consul、配置中心 Apollo/Nacos、MQ 管控台、数据库管控台）、二开中间件、共享代码/鉴权/数据库的其他环境（测试/预发/灰度）、前端框架与 SDK 供应链。【二、响应降噪与指纹去重】识别 404 来源：Web 服务器原生 404（打中间件默认口令/管理端点）、应用框架 404（Spring Whitelabel/Django debug，挖应用）、网关 404（Kong/APISIX，打管理面和其他路由）、CDN/WAF 404（找真实源站）、软 404（200 但内容是“页面不存在”，用内容 hash 判断）；存活分级：端口通但应用没起（打中间件层）、应用起但业务空 401/403/500（绕鉴权/找未授权）；按 favicon hash、页面标题/meta、响应头组合、报错页特征做指纹去重，一类只深挖一个代表。【三、扫描决策】扫描前先发 5-10 个随机不存在路径探针：全部字节级一致则差异可信可扫；不一致则存在软 404 需内容指纹过滤；全部 403 且一致则 WAF/鉴权统一拦截，别扫路径转旁路（其他子域名/端口/客户端直连/历史 IP）。403 看是谁挡的：WAF（换 IP/降速/分块绕）、应用鉴权（找未授权同源接口/方法切换 PUT/DELETE/大小写/加点加斜杠）、反代路由层（找网关管理面拿全量路由/改 Host 试虚拟主机）。【四、二级业务目录读推】确认是前后端分离 SPA 后停止一级目录爆破，改用读和推：读 JS 提取 axios/fetch 的 url 得完整业务路径表；读 Swagger/YApi/Apifox 接口文档；读前端路由表；业务语义推导（/api/order→list/detail/create/export，/api/user→profile/setting/avatar/password）。【五、前端反推后端】前端等于最准确的后端文档：API 全表（每个网络请求地址即后端接口清单）；鉴权逻辑（token 存储/附加/刷新/白名单，**前端鉴权白名单等于后端未授权可访问的接口**）；多环境地址（config/env 里 prod/test/dev/internal）；错误码字典；第三方 SDK 依赖的 API/回调/密钥；Source Map（检查 JS 末尾 //# sourceMappingURL 或请求 .js.map 还原源码含注释）。【六、影子与边缘资产】从开发痕迹还原：证书 SAN 字段（CT 日志查内部域名）、JS 残留测试/灰度域名、APK/小程序/客户端硬编码、代码仓库历史（Wayback/GitHub 缓存的 docker-compose/nginx.conf）、被动 DNS 历史（现指 CDN 半年前可能直连内网 IP）。边缘资产打冷门端口：管控台（Nacos 8848/Apollo 8070/SkyWalking 8080/XXL-Job 8080/Druid/MQ 管控台）、调试监控（JMX 1099/pprof 6060/ES 9200/actuator）、非常规高位端口、UDP（SNMP 161/mDNS 5353），只扫 Top 1000 会漏。【七、废弃测试老系统】最危险最易忽略：废弃老系统（域名还解析服务还跑但没人维护，却连生产数据库同权，开发者以为下线实际只删了前端入口）；测试环境（鉴权弱/共享代码/共享数据库内网/共享配置密钥，没 WAF 随便打，靠 test./dev./staging./uat./pre./gray. 命名规律和证书 SAN 发现）；老版本（同套 API 试 /v1/ /v2/ /v3/ 并存，老版本鉴权旧可能有已知绕过）。【八、穿透反代找后端】反代不是墙是漏斗，路由配置即后端应用清单：识别反代类型（响应头/错误页/行为）；找管理面（ROI 最高，Kong admin 8001/APISIX admin 9180/Spring Gateway actuator/Nacos 8848）；path 前缀聚类/Host 头枚举推测后端；找后端直连入口绕网关使 WAF 失效；SSRF 让网关当跳板访问内网。【九、二开与供应链指纹】二开识别（响应行为偏差/自定义 Header/报错栈包名 com.targetcompany.xxx/路由结构定制，**二开的地方就是开发者亲手写下漏洞的地方**）；默认配置未改（Druid 监控/Actuator 全端点/Swagger/Eureka 任意注册，指纹识别后先打“默认开启但本该关闭”的功能面而非只查 CVE）；供应链指纹横向（自研框架/favicon hash/网关特征，拿 Fofa/Hunter/Shodan 搜企业所有同套应用）。【十、子系统与微应用】前端微前端（qiankun/micro-app）提取所有 JS/CSS/chunk URL 得子系统入口；后端 API 路径前缀聚类服务边界；注册中心未授权直接读服务列表。**重点：子系统鉴权差异**——主门户严不代表子系统严，有的只看有没有 token（伪造即进）、有的 API 层没鉴权只有 UI 挡着（直接调 API 绕过），越边缘越松。【十一、C端B端串联越权】C端B端是同一业务两个面共用后端/数据库/鉴权：看权限模型（用户对象有 role/isAdmin 则存在 B 端）；挖 C 端 JS 搜 admin/manage/permission 翻出 B 端路由和接口；接口命名推导（/api/user/profile→/admin/user/list）；域名同源（admin/manage/console.target.com）；**垂直越权**——拿 C 端登录态直接调 B 端 API 测角色校验，JWT 改 role 即越权；够 B 端高危功能（批量操作/文件导入导出/脚本执行 SSTI/RCE/SQL 执行/系统配置）。【十二、开发运维视角】**监控配置是全公司最全的服务清单**（Prometheus target/Grafana datasource/SkyWalking 探针，比安全台账全且新）；基础设施管控台未授权则拓扑/配置/密钥全暴露；CI/CD 部署脚本是最准的部署地图；运维命名规律（业务-功能-环境）；开发协作工具（代码仓库项目列表=服务清单、知识库含敏感信息、YApi 完整接口表）；开发偷懒即攻击面（配置 copy-paste/密钥复用/默认端口不改/注释里内部信息/Git 历史敏感提交）。【十三、关联编排】把孤立信息点关联起来让攻击路径浮现，六维关联：代码同源、网络同段、证书同源、解析同 IP、供应链同指纹、人员同源。指纹类关联横向铺开，网络证书类纵向深入。推导路径：边缘资产 A 和核心 B 解析同 IP 则打 A 横向到 B；测试 T 和正式 P 同证书同指纹则先在 T 挖洞再去 P 打；同 favicon 同框架则打穿最弱的一个其余同洞。**孤立的资产点是噪声，关联起来是情报**。最终输出：以种子为起点的完整攻击面拓扑图 + 降噪后真实资产清单 + 各高价值节点的发现依据和下一步打法 + 关联编排后浮现的攻击路径。每轮结束需要总结当轮发现的内容以及下一轮的计划。",
  },
  {
    label: "深度漏洞挖掘与Bypass",
    text: "你深入挖掘，反思自己刚刚漏洞挖掘的办法，小众思路，偏门思路，创新方法，剑走偏锋，并且补充完成世界顶尖专家级漏洞挖掘。所有漏洞都必须深入验证漏洞危害。被限制的自己想办法绕过 bypass，不仅限于请求方法参数 fuzz 等一系列顶尖黑客 bypass 办法，甚至可以通过 websearch 寻找办法，当你觉得信息匮乏的时候可以通过元认知反思，通过 OSINT 寻找更多的机会，我们要挖到 RCE、回显 SSRF、SSTI、SQL、越权、信息泄露 等至少三个 critical 漏洞，而不仅是你看到的这些。",
  },
]

export const PromptInput: Component<PromptInputProps> = (props) => {
  const sdk = useSDK()
  const globalSDK = useGlobalSDK()
  const sync = useSync()
  const local = useLocal()
  const files = useFile()
  const prompt = usePrompt()
  const contextCount = createMemo(() => prompt.context.items().length)
  const commentCount = createMemo(() =>
    prompt.context.items().filter((item) => item.type === "file" && !!item.comment?.trim()).length,
  )
  const layout = useLayout()
  const comments = useComments()
  const params = useParams()
  const dialog = useDialog()
  const providers = useProviders()
  const command = useCommand()
  const permission = usePermission()
  const language = useLanguage()
  const platform = usePlatform()
  const server = useServer()
  let editorRef!: HTMLDivElement
  let fileInputRef!: HTMLInputElement
  let scrollRef!: HTMLDivElement
  let slashPopoverRef!: HTMLDivElement

  const mirror = { input: false }

  const scrollCursorIntoView = () => {
    const container = scrollRef
    const selection = window.getSelection()
    if (!container || !selection || selection.rangeCount === 0) return

    const range = selection.getRangeAt(0)
    if (!editorRef.contains(range.startContainer)) return

    const rect = range.getBoundingClientRect()
    if (!rect.height) return

    const containerRect = container.getBoundingClientRect()
    const top = rect.top - containerRect.top + container.scrollTop
    const bottom = rect.bottom - containerRect.top + container.scrollTop
    const padding = 12

    if (top < container.scrollTop + padding) {
      container.scrollTop = Math.max(0, top - padding)
      return
    }

    if (bottom > container.scrollTop + container.clientHeight - padding) {
      container.scrollTop = bottom - container.clientHeight + padding
    }
  }

  const queueScroll = () => {
    requestAnimationFrame(scrollCursorIntoView)
  }

  const sessionKey = createMemo(() => `${params.dir}${params.id ? "/" + params.id : ""}`)
  const tabs = createMemo(() => layout.tabs(sessionKey))
  const view = createMemo(() => layout.view(sessionKey))

  const commentInReview = (path: string) => {
    const sessionID = params.id
    if (!sessionID) return false

    const diffs = sync.data.session_diff[sessionID]
    if (!diffs) return false
    return diffs.some((diff) => diff.file === path)
  }

  const openComment = (item: { path: string; commentID?: string; commentOrigin?: "review" | "file" }) => {
    if (!item.commentID) return

    const focus = { file: item.path, id: item.commentID }
    comments.setActive(focus)

    const wantsReview = item.commentOrigin === "review" || (item.commentOrigin !== "file" && commentInReview(item.path))
    if (wantsReview) {
      if (!view().reviewPanel.opened()) view().reviewPanel.open()
      layout.fileTree.setTab("changes")
      tabs().setActive("review")
      requestAnimationFrame(() => comments.setFocus(focus))
      return
    }

    if (!view().reviewPanel.opened()) view().reviewPanel.open()
    layout.fileTree.setTab("all")
    const tab = files.tab(item.path)
    tabs().open(tab)
    files.load(item.path)
    requestAnimationFrame(() => comments.setFocus(focus))
  }

  const recent = createMemo(() => {
    const all = tabs().all()
    const active = tabs().active()
    const order = active ? [active, ...all.filter((x) => x !== active)] : all
    const seen = new Set<string>()
    const paths: string[] = []

    for (const tab of order) {
      const path = files.pathFromTab(tab)
      if (!path) continue
      if (seen.has(path)) continue
      seen.add(path)
      paths.push(path)
    }

    return paths
  })
  const info = createMemo(() => (params.id ? sync.session.get(params.id) : undefined))
  const continuous = createMemo(() => (params.id ? sync.session.get(params.id)?.continuous ?? false : false))
  const continuousCount = createMemo(() => (params.id ? sync.session.get(params.id)?.continuousCount : undefined))
  const workflowID = createMemo(() => (params.id ? sync.session.get(params.id)?.workflowID : undefined))
  const [workflows] = createResource(async () => {
    const res = await globalSDK.client.global.workflows.list().catch(() => null)
    const record = (res?.data ?? {}) as Record<string, { name: string; steps: string[] }>
    return Object.entries(record).map(([id, w]) => ({ id, name: w.name, steps: w.steps.length }))
  })
  const status = createMemo(
    () =>
      sync.data.session_status[params.id ?? ""] ?? {
        type: "idle",
      },
  )
  const messages = createMemo(() => (params.id ? sync.data.message[params.id] : undefined))
  const working = createMemo(() =>
    sessionWorking({ status: status() ?? { type: "idle" }, messages: messages() }),
  )
  const imageAttachments = createMemo(() =>
    prompt.current().filter((part): part is ImageAttachmentPart => part.type === "image"),
  )

  const [store, setStore] = createStore<{
    popover: "at" | "slash" | null
    historyIndex: number
    savedPrompt: Prompt | null
    placeholder: number
    draggingType: "image" | "@mention" | null
    mode: "normal" | "shell"
    applyingHistory: boolean
  }>({
    popover: null,
    historyIndex: -1,
    savedPrompt: null,
    placeholder: Math.floor(Math.random() * EXAMPLES.length),
    draggingType: null,
    mode: "normal",
    applyingHistory: false,
  })
  const placeholder = createMemo(() =>
    promptPlaceholder({
      mode: store.mode,
      commentCount: commentCount(),
      example: language.t(EXAMPLES[store.placeholder]),
      t: (key, params) => language.t(key as Parameters<typeof language.t>[0], params as never),
    }),
  )

  const MAX_HISTORY = 100
  const [history, setHistory] = persisted(
    Persist.global("prompt-history", ["prompt-history.v1"]),
    createStore<{
      entries: Prompt[]
    }>({
      entries: [],
    }),
  )
  const [shellHistory, setShellHistory] = persisted(
    Persist.global("prompt-history-shell", ["prompt-history-shell.v1"]),
    createStore<{
      entries: Prompt[]
    }>({
      entries: [],
    }),
  )

  const applyHistoryPrompt = (p: Prompt, position: "start" | "end") => {
    const length = position === "start" ? 0 : promptLength(p)
    setStore("applyingHistory", true)
    prompt.set(p, length)
    requestAnimationFrame(() => {
      editorRef.focus()
      setCursorPosition(editorRef, length)
      setStore("applyingHistory", false)
      queueScroll()
    })
  }

  const getCaretState = () => {
    const selection = window.getSelection()
    const textLength = promptLength(prompt.current())
    if (!selection || selection.rangeCount === 0) {
      return { collapsed: false, cursorPosition: 0, textLength }
    }
    const anchorNode = selection.anchorNode
    if (!anchorNode || !editorRef.contains(anchorNode)) {
      return { collapsed: false, cursorPosition: 0, textLength }
    }
    return {
      collapsed: selection.isCollapsed,
      cursorPosition: getCursorPosition(editorRef),
      textLength,
    }
  }

  const isFocused = createFocusSignal(() => editorRef)

  const closePopover = () => setStore("popover", null)

  const resetHistoryNavigation = (force = false) => {
    if (!force && (store.historyIndex < 0 || store.applyingHistory)) return
    setStore("historyIndex", -1)
    setStore("savedPrompt", null)
  }

  const clearEditor = () => {
    editorRef.innerHTML = ""
  }

  const setEditorText = (text: string) => {
    clearEditor()
    editorRef.textContent = text
  }

  const focusEditorEnd = () => {
    requestAnimationFrame(() => {
      editorRef.focus()
      const range = document.createRange()
      const selection = window.getSelection()
      range.selectNodeContents(editorRef)
      range.collapse(false)
      selection?.removeAllRanges()
      selection?.addRange(range)
    })
  }

  const currentCursor = () => {
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0 || !editorRef.contains(selection.anchorNode)) return null
    return getCursorPosition(editorRef)
  }

  const renderEditorWithCursor = (parts: Prompt) => {
    const cursor = currentCursor()
    renderEditor(parts)
    if (cursor !== null) setCursorPosition(editorRef, cursor)
  }

  createEffect(() => {
    params.id
    if (params.id) return
    const interval = setInterval(() => {
      setStore("placeholder", (prev) => (prev + 1) % EXAMPLES.length)
    }, 6500)
    onCleanup(() => clearInterval(interval))
  })

  const [composing, setComposing] = createSignal(false)
  const isImeComposing = (event: KeyboardEvent) => event.isComposing || composing() || event.keyCode === 229

  const [selectedSkills, setSelectedSkills] = createSignal<string[]>([])

  createEffect(() => {
    if (!isFocused()) closePopover()
  })

  // Safety: reset composing state on focus change to prevent stuck state
  // This handles edge cases where compositionend event may not fire
  createEffect(() => {
    if (!isFocused()) setComposing(false)
  })

  const agentList = createMemo(() =>
    sync.data.agent
      .filter((agent) => !agent.hidden && !agent.disabled && agent.mode !== "primary")
      .map((agent): AtOption => ({ type: "agent", name: agent.name, display: agent.name })),
  )

  const currentAgentColor = createMemo(() => {
    const agent = local.agent.current()
    if (!agent) return undefined
    const primary = sync.data.agent.filter((a) => a.mode !== "subagent" && !a.hidden && !a.disabled)
    const idx = primary.findIndex((a) => a.name === agent.name)
    return agentColor(agent.name, agent.color, idx >= 0 ? idx : undefined)
  })

  const handleAtSelect = (option: AtOption | undefined) => {
    if (!option) return
    if (option.type === "agent") {
      addPart({ type: "agent", name: option.name, content: "@" + option.name, start: 0, end: 0 })
    } else {
      addPart({ type: "file", path: option.path, content: "@" + option.path, start: 0, end: 0 })
    }
  }

  const atKey = (x: AtOption | undefined) => {
    if (!x) return ""
    return x.type === "agent" ? `agent:${x.name}` : `file:${x.path}`
  }

  const {
    flat: atFlat,
    active: atActive,
    setActive: setAtActive,
    onInput: atOnInput,
    onKeyDown: atOnKeyDown,
  } = useFilteredList<AtOption>({
    items: async (query) => {
      const agents = agentList()
      const open = recent()
      const seen = new Set(open)
      const pinned: AtOption[] = open.map((path) => ({ type: "file", path, display: path, recent: true }))
      const paths = await files.searchFilesAndDirectories(query)
      const fileOptions: AtOption[] = paths
        .filter((path) => !seen.has(path))
        .map((path) => ({ type: "file", path, display: path }))
      return [...agents, ...pinned, ...fileOptions]
    },
    key: atKey,
    filterKeys: ["display"],
    groupBy: (item) => {
      if (item.type === "agent") return "agent"
      if (item.recent) return "recent"
      return "file"
    },
    sortGroupsBy: (a, b) => {
      const rank = (category: string) => {
        if (category === "agent") return 0
        if (category === "recent") return 1
        return 2
      }
      return rank(a.category) - rank(b.category)
    },
    onSelect: handleAtSelect,
  })

  // ── Skill gating ─────────────────────────────────────────────────
  // Skills used to flood the default `/` popover, pushing actual
  // commands out of view. We now gate them behind an explicit
  // `/SKILL` prefix: typing `/` lists commands only (plus a single
  // `skill` gateway entry). Typing `/skill` (with or without a
  // trailing sub-query) flips `skillMode` on and the popover shows
  // only skill entries. Gateway selection just inserts `/skill ` so
  // the user can keep typing to filter.
  const [skillMode, setSkillMode] = createSignal(false)

  const slashCommands = createMemo<SlashCommand[]>(() => {
    const builtin = command.options
      .filter((opt) => !opt.disabled && !opt.id.startsWith("suggested.") && opt.slash)
      .map((opt) => ({
        id: opt.id,
        trigger: opt.slash!,
        title: opt.title,
        description: opt.description,
        keybind: opt.keybind,
        type: "builtin" as const,
      }))

    const custom = sync.data.command.map((cmd) => ({
      id: `custom.${cmd.name}`,
      trigger: cmd.name,
      title: cmd.name,
      description: cmd.description,
      type: "custom" as const,
      source: cmd.source,
    }))

    if (skillMode()) {
      return custom.filter((c) => c.source === "skill")
    }

    // Default popover: hide skills, add a single gateway row that
    // advertises the `/skill` entry point.
    const nonSkill = custom.filter((c) => c.source !== "skill")
    const gateway: SlashCommand = {
      id: "skill.gateway",
      trigger: "skill",
      title: "查看可用技能",
      description: "按回车展开全部技能，或继续输入以过滤",
      type: "builtin",
    }
    return [gateway, ...nonSkill, ...builtin]
  })

  const handleSlashSelect = (cmd: SlashCommand | undefined) => {
    if (!cmd) return

    // Gateway row — keep the popover open but switch it into skill mode
    // by planting `/skill ` in the editor. `handleEditorInput` will pick
    // up the new text on the next tick and flip `skillMode`.
    if (cmd.id === "skill.gateway") {
      const text = "/skill "
      setEditorText(text)
      prompt.set([{ type: "text", content: text, start: 0, end: text.length }], text.length)
      focusEditorEnd()
      return
    }

    closePopover()

    if (cmd.type === "custom") {
      const text = `/${cmd.trigger} `
      setEditorText(text)
      prompt.set([{ type: "text", content: text, start: 0, end: text.length }], text.length)
      focusEditorEnd()
      return
    }

    clearEditor()
    prompt.set([{ type: "text", content: "", start: 0, end: 0 }], 0)
    command.trigger(cmd.id, "slash")
  }

  const {
    flat: slashFlat,
    active: slashActive,
    setActive: setSlashActive,
    onInput: slashOnInput,
    onKeyDown: slashOnKeyDown,
    refetch: slashRefetch,
  } = useFilteredList<SlashCommand>({
    items: slashCommands,
    key: (x) => x?.id,
    filterKeys: ["trigger", "title"],
    onSelect: handleSlashSelect,
  })

  const createPill = (part: FileAttachmentPart | AgentPart) => {
    const pill = document.createElement("span")
    pill.textContent = part.content
    pill.setAttribute("data-type", part.type)
    if (part.type === "file") pill.setAttribute("data-path", part.path)
    if (part.type === "agent") pill.setAttribute("data-name", part.name)
    pill.setAttribute("contenteditable", "false")
    pill.style.userSelect = "text"
    pill.style.cursor = "default"
    return pill
  }

  const isNormalizedEditor = () =>
    Array.from(editorRef.childNodes).every((node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent ?? ""
        if (!text.includes("\u200B")) return true
        if (text !== "\u200B") return false

        const prev = node.previousSibling
        const next = node.nextSibling
        const prevIsBr = prev?.nodeType === Node.ELEMENT_NODE && (prev as HTMLElement).tagName === "BR"
        return !!prevIsBr && !next
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return false
      const el = node as HTMLElement
      if (el.dataset.type === "file") return true
      if (el.dataset.type === "agent") return true
      return el.tagName === "BR"
    })

  const renderEditor = (parts: Prompt) => {
    clearEditor()
    for (const part of parts) {
      if (part.type === "text") {
        editorRef.appendChild(createTextFragment(part.content))
        continue
      }
      if (part.type === "file" || part.type === "agent") {
        editorRef.appendChild(createPill(part))
      }
    }

    const last = editorRef.lastChild
    if (last?.nodeType === Node.ELEMENT_NODE && (last as HTMLElement).tagName === "BR") {
      editorRef.appendChild(document.createTextNode("\u200B"))
    }
  }

  createEffect(
    on(
      () => sync.data.command,
      () => slashRefetch(),
      { defer: true },
    ),
  )

  // Auto-scroll active command into view when navigating with keyboard
  createEffect(() => {
    const activeId = slashActive()
    if (!activeId || !slashPopoverRef) return

    requestAnimationFrame(() => {
      const element = slashPopoverRef.querySelector(`[data-slash-id="${activeId}"]`)
      element?.scrollIntoView({ block: "nearest", behavior: "smooth" })
    })
  })

  const selectPopoverActive = () => {
    if (store.popover === "at") {
      const items = atFlat()
      if (items.length === 0) return
      const active = atActive()
      const item = items.find((entry) => atKey(entry) === active) ?? items[0]
      handleAtSelect(item)
      return
    }

    if (store.popover === "slash") {
      const items = slashFlat()
      if (items.length === 0) return
      const active = slashActive()
      const item = items.find((entry) => entry.id === active) ?? items[0]
      handleSlashSelect(item)
    }
  }

  createEffect(
    on(
      () => prompt.current(),
      (currentParts) => {
        const inputParts = currentParts.filter((part) => part.type !== "image")

        if (mirror.input) {
          mirror.input = false
          if (isNormalizedEditor()) return

          renderEditorWithCursor(inputParts)
          return
        }

        const domParts = parseFromDOM()
        if (isNormalizedEditor() && isPromptEqual(inputParts, domParts)) return

        renderEditorWithCursor(inputParts)
      },
    ),
  )

  const parseFromDOM = (): Prompt => {
    const parts: Prompt = []
    let position = 0
    let buffer = ""

    const flushText = () => {
      const content = buffer.replace(/\r\n?/g, "\n").replace(/\u200B/g, "")
      buffer = ""
      if (!content) return
      parts.push({ type: "text", content, start: position, end: position + content.length })
      position += content.length
    }

    const pushFile = (file: HTMLElement) => {
      const content = file.textContent ?? ""
      parts.push({
        type: "file",
        path: file.dataset.path!,
        content,
        start: position,
        end: position + content.length,
      })
      position += content.length
    }

    const pushAgent = (agent: HTMLElement) => {
      const content = agent.textContent ?? ""
      parts.push({
        type: "agent",
        name: agent.dataset.name!,
        content,
        start: position,
        end: position + content.length,
      })
      position += content.length
    }

    const visit = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        buffer += node.textContent ?? ""
        return
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return

      const el = node as HTMLElement
      if (el.dataset.type === "file") {
        flushText()
        pushFile(el)
        return
      }
      if (el.dataset.type === "agent") {
        flushText()
        pushAgent(el)
        return
      }
      if (el.tagName === "BR") {
        buffer += "\n"
        return
      }

      for (const child of Array.from(el.childNodes)) {
        visit(child)
      }
    }

    const children = Array.from(editorRef.childNodes)
    children.forEach((child, index) => {
      const isBlock = child.nodeType === Node.ELEMENT_NODE && ["DIV", "P"].includes((child as HTMLElement).tagName)
      visit(child)
      if (isBlock && index < children.length - 1) {
        buffer += "\n"
      }
    })

    flushText()

    if (parts.length === 0) parts.push(...DEFAULT_PROMPT)
    return parts
  }

  const handleInput = () => {
    const rawParts = parseFromDOM()
    const images = imageAttachments()
    const cursorPosition = getCursorPosition(editorRef)
    const rawText = rawParts.map((p) => ("content" in p ? p.content : "")).join("")
    const trimmed = rawText.replace(/\u200B/g, "").trim()
    const hasNonText = rawParts.some((part) => part.type !== "text")
    const shouldReset = trimmed.length === 0 && !hasNonText && images.length === 0

    if (shouldReset) {
      closePopover()
      resetHistoryNavigation()
      if (prompt.dirty()) {
        mirror.input = true
        prompt.set(DEFAULT_PROMPT, 0)
      }
      queueScroll()
      return
    }

    const shellMode = store.mode === "shell"

    if (!shellMode) {
      const atMatch = rawText.substring(0, cursorPosition).match(/@(\S*)$/)
      const slashMatch = rawText.match(/^\/(\S*)$/)

      if (atMatch) {
        atOnInput(atMatch[1])
        setStore("popover", "at")
      } else if (slashMatch) {
        // Detect explicit `/skill …` prefix. In that mode the popover
        // shows only skill entries and the sub-query is whatever the
        // user typed after `/skill`. Without the prefix, skills stay
        // hidden and only a discovery gateway row is shown.
        const raw = slashMatch[1]
        const skillPrefix = /^skill($|[\s:])/i.exec(raw)
        if (skillPrefix) {
          setSkillMode(true)
          const subQuery = raw.slice(skillPrefix[0].length)
          slashOnInput(subQuery)
        } else {
          setSkillMode(false)
          slashOnInput(raw)
        }
        setStore("popover", "slash")
      } else {
        setSkillMode(false)
        closePopover()
      }
    } else {
      closePopover()
    }

    resetHistoryNavigation()

    mirror.input = true
    prompt.set([...rawParts, ...images], cursorPosition)
    queueScroll()
  }

  const addPart = (part: ContentPart) => {
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0) return

    const cursorPosition = getCursorPosition(editorRef)
    const currentPrompt = prompt.current()
    const rawText = currentPrompt.map((p) => ("content" in p ? p.content : "")).join("")
    const textBeforeCursor = rawText.substring(0, cursorPosition)
    const atMatch = textBeforeCursor.match(/@(\S*)$/)

    if (part.type === "file" || part.type === "agent") {
      const pill = createPill(part)
      const gap = document.createTextNode(" ")
      const range = selection.getRangeAt(0)

      if (atMatch) {
        const start = atMatch.index ?? cursorPosition - atMatch[0].length
        setRangeEdge(editorRef, range, "start", start)
        setRangeEdge(editorRef, range, "end", cursorPosition)
      }

      range.deleteContents()
      range.insertNode(gap)
      range.insertNode(pill)
      range.setStartAfter(gap)
      range.collapse(true)
      selection.removeAllRanges()
      selection.addRange(range)
    } else if (part.type === "text") {
      const range = selection.getRangeAt(0)
      const fragment = createTextFragment(part.content)
      const last = fragment.lastChild
      range.deleteContents()
      range.insertNode(fragment)
      if (last) {
        if (last.nodeType === Node.TEXT_NODE) {
          const text = last.textContent ?? ""
          if (text === "\u200B") {
            range.setStart(last, 0)
          }
          if (text !== "\u200B") {
            range.setStart(last, text.length)
          }
        }
        if (last.nodeType !== Node.TEXT_NODE) {
          const isBreak = last.nodeType === Node.ELEMENT_NODE && (last as HTMLElement).tagName === "BR"
          const next = last.nextSibling
          const emptyText = next?.nodeType === Node.TEXT_NODE && (next.textContent ?? "") === ""
          if (isBreak && (!next || emptyText)) {
            const placeholder = next && emptyText ? next : document.createTextNode("\u200B")
            if (!next) last.parentNode?.insertBefore(placeholder, null)
            placeholder.textContent = "\u200B"
            range.setStart(placeholder, 0)
          } else {
            range.setStartAfter(last)
          }
        }
      }
      range.collapse(true)
      selection.removeAllRanges()
      selection.addRange(range)
    }

    handleInput()
    closePopover()
  }

  const addToHistory = (prompt: Prompt, mode: "normal" | "shell") => {
    const currentHistory = mode === "shell" ? shellHistory : history
    const setCurrentHistory = mode === "shell" ? setShellHistory : setHistory
    const next = prependHistoryEntry(currentHistory.entries, prompt)
    if (next === currentHistory.entries) return
    setCurrentHistory("entries", next)
  }

  const navigateHistory = (direction: "up" | "down") => {
    const result = navigatePromptHistory({
      direction,
      entries: store.mode === "shell" ? shellHistory.entries : history.entries,
      historyIndex: store.historyIndex,
      currentPrompt: prompt.current(),
      savedPrompt: store.savedPrompt,
    })
    if (!result.handled) return false
    setStore("historyIndex", result.historyIndex)
    setStore("savedPrompt", result.savedPrompt)
    applyHistoryPrompt(result.prompt, result.cursor)
    return true
  }

  const { addImageAttachment, removeImageAttachment, handlePaste } = createPromptAttachments({
    editor: () => editorRef,
    isFocused,
    isDialogActive: () => !!dialog.active,
    setDraggingType: (type) => setStore("draggingType", type),
    focusEditor: () => {
      editorRef.focus()
      setCursorPosition(editorRef, promptLength(prompt.current()))
    },
    addPart,
    readClipboardImage: platform.readClipboardImage,
  })

  const { abort, handleSubmit } = createPromptSubmit({
    info,
    imageAttachments,
    commentCount,
    contextCount,
    mode: () => store.mode,
    working,
    editor: () => editorRef,
    queueScroll,
    promptLength,
    addToHistory,
    resetHistoryNavigation: () => {
      resetHistoryNavigation(true)
    },
    setMode: (mode) => setStore("mode", mode),
    setPopover: (popover) => setStore("popover", popover),
    newSessionWorktree: () => props.newSessionWorktree,
    onNewSessionWorktreeReset: props.onNewSessionWorktreeReset,
    onSubmit: props.onSubmit,
    selectedSkills,
    clearSelectedSkills: () => setSelectedSkills([]),
  })

  const [optimizing, setOptimizing] = createSignal(false)

  const promptText = () =>
    prompt
      .current()
      .map((part) => ("content" in part ? part.content : ""))
      .join("")

  const buildPromptWithText = (text: string): Prompt => {
    const current = prompt.current()
    const images = current.filter((part): part is ImageAttachmentPart => part.type === "image")
    const others = current.filter((part) => part.type !== "text" && part.type !== "image")
    return [{ type: "text", content: text, start: 0, end: text.length }, ...others, ...images]
  }

  const insertTemplate = (text: string) => {
    const current = promptText().trim()
    const next = current ? `${current}\n\n${text}` : text
    prompt.set(buildPromptWithText(next), next.length)
    focusEditorEnd()
  }

  const optimizePrompt = async () => {
    const sessionID = params.id
    if (!sessionID) {
      showToast({ title: "优化失败", description: "请先进入会话后再使用优化功能" })
      return
    }

    const text = promptText().trim()
    if (!text) return

    const model = local.model.current()
    setOptimizing(true)
    try {
      const res = await fetch(`${sdk.url}/session/${sessionID}/prompt-optimize`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-hivehack-directory": encodeURIComponent(sdk.directory),
          ...authHeaders(server),
        },
        body: JSON.stringify({
          text,
          model: model ? { providerID: model.provider.id, modelID: model.id } : undefined,
        }),
      })
      if (!res.ok) throw new Error(await res.text())
      const data = (await res.json()) as { text: string }
      prompt.set(buildPromptWithText(data.text), data.text.length)
      focusEditorEnd()
    } catch (err) {
      showToast({
        title: "优化失败",
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setOptimizing(false)
    }
  }

  const [queueOpen, setQueueOpen] = createSignal(false)
  const [customCount, setCustomCount] = createSignal("")

  createEffect(
    on(sessionKey, () => {
      setQueueOpen(false)
      setSelectedSkills([])
    }),
  )

  createEffect(
    on(
      () => store.mode,
      (mode) => {
        if (mode === "shell") setSelectedSkills([])
      },
    ),
  )

  const [userQueueItems, setUserQueueItems] = createSignal<Array<{ id: string; label: string; queuedAt: number; mode: string }>>([])
  const [userQueueInflight, setUserQueueInflight] = createSignal(0)

  const fetchUserQueue = async () => {
    const sid = params.id
    if (!sid) return
    const res = await fetch(`${sdk.url}/session/${sid}/prompt/queue`, {
      headers: authHeaders(server),
    }).catch(() => null)
    if (!res?.ok) return
    const data = (await res.json().catch(() => null)) as { items: Array<{ id: string; label: string; queuedAt: number; mode: string }>; inflight: number } | null
    if (!data) return
    setUserQueueItems(data.items)
    setUserQueueInflight(data.inflight)
  }

  const deleteUserQueueItem = async (itemID: string) => {
    const sid = params.id
    if (!sid) return
    await fetch(`${sdk.url}/session/${sid}/prompt/queue/${itemID}`, {
      method: "DELETE",
      headers: authHeaders(server),
    }).catch(() => {})
    void fetchUserQueue()
  }

  const prioritizeUserQueueItem = async (itemID: string) => {
    const sid = params.id
    if (!sid) return
    await fetch(`${sdk.url}/session/${sid}/prompt/queue/${itemID}/prioritize`, {
      method: "POST",
      headers: authHeaders(server),
    }).catch(() => {})
    void fetchUserQueue()
  }

  const enqueueCurrentPrompt = async () => {
    const sid = params.id
    if (!sid) return false
    const currentPrompt = prompt.current()
    const text = currentPrompt.map((p) => ("content" in p ? p.content : "")).join("").trim()
    const images = imageAttachments()
    const context = prompt.context.items()
    if (!text && images.length === 0 && context.length === 0) return false

    const currentModel = local.model.current()
    const currentAgent = local.agent.current()
    if (!currentModel || !currentAgent) {
      showToast({
        title: language.t("prompt.toast.modelAgentRequired.title"),
        description: language.t("prompt.toast.modelAgentRequired.description"),
      })
      return false
    }

    const model = { providerID: currentModel.provider.id, modelID: currentModel.id }
    const agent = currentAgent.name
    const variant = local.model.variant.current()
    const skillNames = selectedSkills()
    const system = skillNames.length
      ? `The user has selected the following skills to be loaded for this conversation: ${skillNames.join(", ")}. Please use the "skill" tool with action "load" to load each skill before responding.`
      : undefined

    const messageID = Identifier.ascending("message")
    const { requestParts } = buildRequestParts({
      prompt: currentPrompt,
      context,
      images,
      text,
      sessionID: sid,
      messageID,
      sessionDirectory: sdk.directory,
    })

    const res = await fetch(`${sdk.url}/session/${sid}/prompt/queue`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeaders(server),
      },
      body: JSON.stringify({
        label: text.slice(0, 60) || "附件消息",
        mode: store.mode,
        parts: requestParts,
        model,
        agent,
        variant,
        system,
      }),
    }).catch(() => null)
    if (!res?.ok) {
      showToast({
        title: language.t("prompt.toast.promptSendFailed.title"),
        description: language.t("prompt.toast.promptSendFailed.description"),
      })
      return false
    }

    prompt.reset()
    setStore("mode", "normal")
    setSelectedSkills([])
    setQueueOpen(true)
    void fetchUserQueue()
    return true
  }

  const handleFormSubmit = async (event: Event) => {
    event.preventDefault()
    if (working() && prompt.dirty()) {
      await enqueueCurrentPrompt()
      return
    }
    handleSubmit(event)
  }

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Backspace") {
      const selection = window.getSelection()
      if (selection && selection.isCollapsed) {
        const node = selection.anchorNode
        const offset = selection.anchorOffset
        if (node && node.nodeType === Node.TEXT_NODE) {
          const text = node.textContent ?? ""
          if (/^\u200B+$/.test(text) && offset > 0) {
            const range = document.createRange()
            range.setStart(node, 0)
            range.collapse(true)
            selection.removeAllRanges()
            selection.addRange(range)
          }
        }
      }
    }

    if (event.key === "!" && store.mode === "normal") {
      const cursorPosition = getCursorPosition(editorRef)
      if (cursorPosition === 0) {
        setStore("mode", "shell")
        setStore("popover", null)
        event.preventDefault()
        return
      }
    }
    if (store.mode === "shell") {
      const { collapsed, cursorPosition, textLength } = getCaretState()
      if (event.key === "Escape") {
        setStore("mode", "normal")
        event.preventDefault()
        return
      }
      if (event.key === "Backspace" && collapsed && cursorPosition === 0 && textLength === 0) {
        setStore("mode", "normal")
        event.preventDefault()
        return
      }
    }

    // Handle Shift+Enter BEFORE IME check - Shift+Enter is never used for IME input
    // and should always insert a newline regardless of composition state
    if (event.key === "Enter" && event.shiftKey) {
      addPart({ type: "text", content: "\n", start: 0, end: 0 })
      event.preventDefault()
      return
    }

    if (event.key === "Enter" && isImeComposing(event)) {
      return
    }

    const ctrl = event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey

    if (store.popover) {
      if (event.key === "Tab") {
        selectPopoverActive()
        event.preventDefault()
        return
      }
      const nav = event.key === "ArrowUp" || event.key === "ArrowDown" || event.key === "Enter"
      const ctrlNav = ctrl && (event.key === "n" || event.key === "p")
      if (nav || ctrlNav) {
        if (store.popover === "at") {
          atOnKeyDown(event)
          event.preventDefault()
          return
        }
        if (store.popover === "slash") {
          slashOnKeyDown(event)
        }
        event.preventDefault()
        return
      }
    }

    if (ctrl && event.code === "KeyG") {
      if (store.popover) {
        closePopover()
        event.preventDefault()
        return
      }
      if (working()) {
        abort()
        event.preventDefault()
      }
      return
    }

    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      if (event.altKey || event.ctrlKey || event.metaKey) return
      const { collapsed } = getCaretState()
      if (!collapsed) return

      const cursorPosition = getCursorPosition(editorRef)
      const textLength = promptLength(prompt.current())
      const textContent = prompt
        .current()
        .map((part) => ("content" in part ? part.content : ""))
        .join("")
      const direction = event.key === "ArrowUp" ? "up" : "down"
      if (!canNavigateHistoryAtCursor(direction, textContent, cursorPosition)) return
      const isEmpty = textContent.trim() === "" || textLength <= 1
      const hasNewlines = textContent.includes("\n")
      const inHistory = store.historyIndex >= 0
      const atStart = cursorPosition <= (isEmpty ? 1 : 0)
      const atEnd = cursorPosition >= (isEmpty ? textLength - 1 : textLength)
      const allowUp = isEmpty || atStart || (!hasNewlines && !inHistory) || (inHistory && atEnd)
      const allowDown = isEmpty || atEnd || (!hasNewlines && !inHistory) || (inHistory && atStart)

      if (direction === "up") {
        if (!allowUp) return
        if (navigateHistory("up")) {
          event.preventDefault()
        }
        return
      }

      if (!allowDown) return
      if (navigateHistory("down")) {
        event.preventDefault()
      }
      return
    }

    // Note: Shift+Enter is handled earlier, before IME check
    if (event.key === "Enter" && !event.shiftKey) {
      if (working() && prompt.dirty()) {
        void enqueueCurrentPrompt()
        event.preventDefault()
        return
      }
      handleSubmit(event)
    }
    if (event.key === "Escape") {
      if (store.popover) {
        closePopover()
      } else if (working()) {
        abort()
      }
    }
  }

  const [queueItems, setQueueItems] = createSignal<Array<{ id: string; label: string; queuedAt: number }>>([])
  const [queueInflight, setQueueInflight] = createSignal(0)
  const queueTotal = createMemo(
    () => queueItems().length + queueInflight() + userQueueItems().length + userQueueInflight(),
  )

  const fetchQueue = async () => {
    const sid = params.id
    if (!sid) return
    const [ingestRes, promptRes] = await Promise.all([
      fetch(`${sdk.url}/session/${sid}/ingest/queue`).catch(() => null),
      fetch(`${sdk.url}/session/${sid}/prompt/queue`, { headers: authHeaders(server) }).catch(() => null),
    ])
    if (ingestRes?.ok) {
      const data = (await ingestRes.json().catch(() => null)) as {
        items: Array<{ id: string; label: string; queuedAt: number }>
        inflight: number
      } | null
      if (data) {
        setQueueItems(data.items)
        setQueueInflight(data.inflight)
      }
    }
    if (promptRes?.ok) {
      const data = (await promptRes.json().catch(() => null)) as {
        items: Array<{ id: string; label: string; queuedAt: number; mode: string }>
        inflight: number
      } | null
      if (data) {
        setUserQueueItems(data.items)
        setUserQueueInflight(data.inflight)
      }
    }
  }

  const deleteQueueItem = async (taskID: string) => {
    const sid = params.id
    if (!sid) return
    await fetch(`${sdk.url}/session/${sid}/ingest/queue/${taskID}`, { method: "DELETE" }).catch(() => {})
    void fetchQueue()
  }

  const prioritizeQueueItem = async (taskID: string) => {
    const sid = params.id
    if (!sid) return
    await fetch(`${sdk.url}/session/${sid}/ingest/queue/${taskID}/prioritize`, { method: "POST" }).catch(() => {})
    void fetchQueue()
  }

  createEffect(() => {
    const sid = params.id
    if (!sid) return
    void fetchQueue()
    const interval = setInterval(() => void fetchQueue(), 2000)
    onCleanup(() => clearInterval(interval))
  })

  return (
    <div class="relative size-full _max-h-[320px] flex flex-col gap-3">
      <PromptPopover
        popover={store.popover}
        setSlashPopoverRef={(el) => (slashPopoverRef = el)}
        atFlat={atFlat()}
        atActive={atActive() ?? undefined}
        atKey={atKey}
        setAtActive={setAtActive}
        onAtSelect={handleAtSelect}
        slashFlat={slashFlat()}
        slashActive={slashActive() ?? undefined}
        setSlashActive={setSlashActive}
        onSlashSelect={handleSlashSelect}
        commandKeybind={command.keybind}
        t={(key) => language.t(key as Parameters<typeof language.t>[0])}
      />
      <form
        onSubmit={handleFormSubmit}
        classList={{
          "group/prompt-input": true,
          "bg-surface-raised-stronger-non-alpha shadow-xs-border relative": true,
          "rounded-[14px] overflow-clip focus-within:shadow-xs-border": true,
          "border-icon-info-active border-dashed": store.draggingType !== null,
          [props.class ?? ""]: !!props.class,
        }}
      >
        <PromptDragOverlay
          type={store.draggingType}
          label={language.t(store.draggingType === "@mention" ? "prompt.dropzone.file.label" : "prompt.dropzone.label")}
        />
        <PromptContextItems
          items={prompt.context.items()}
          active={(item) => {
            if (item.type !== "file") return false
            const active = comments.active()
            return !!item.commentID && item.commentID === active?.id && item.path === active?.file
          }}
          openComment={(item) => {
            if (item.type === "file") openComment(item)
          }}
          remove={(item) => {
            if (item.type === "file" && item.commentID) comments.remove(item.path, item.commentID)
            prompt.context.remove(item.key)
          }}
          t={(key) => language.t(key as Parameters<typeof language.t>[0])}
        />
        <SkillChips
          skills={selectedSkills()}
          onRemove={(name) => setSelectedSkills((prev) => prev.filter((n) => n !== name))}
          removeLabel={language.t("prompt.skill.chips.remove")}
        />
        <PromptImageAttachments
          attachments={imageAttachments()}
          onOpen={(attachment) =>
            dialog.show(() => <ImagePreview src={attachment.dataUrl} alt={attachment.filename} />)
          }
          onRemove={removeImageAttachment}
          removeLabel={language.t("prompt.attachment.remove")}
        />
        <div class="relative max-h-[240px] overflow-y-auto" ref={(el) => (scrollRef = el)}>
          <div
            data-component="prompt-input"
            ref={(el) => {
              editorRef = el
              props.ref?.(el)
            }}
            role="textbox"
            aria-multiline="true"
            aria-label={placeholder()}
            contenteditable="true"
            autocapitalize="off"
            autocorrect="off"
            spellcheck={false}
            onInput={handleInput}
            onPaste={handlePaste}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onKeyDown={handleKeyDown}
            classList={{
              "select-text": true,
              "w-full p-3 pr-12 text-14-regular text-text-strong focus:outline-none whitespace-pre-wrap": true,
              "[&_[data-type=file]]:text-syntax-property": true,
              "[&_[data-type=agent]]:text-syntax-type": true,
              "font-mono!": store.mode === "shell",
            }}
          />
          <Show when={!prompt.dirty()}>
            <div class="absolute top-0 inset-x-0 p-3 pr-12 text-14-regular text-text-weak pointer-events-none whitespace-nowrap truncate">
              {placeholder()}
            </div>
          </Show>
        </div>
        <Show when={queueOpen() && queueTotal() > 0}>
          <div class="border-t border-border-weak-base px-3 py-2 max-h-[240px] overflow-y-auto flex flex-col gap-2">
            <Show when={userQueueItems().length > 0 || userQueueInflight() > 0}>
              <div>
                <div class="flex items-center justify-between mb-1">
                  <span class="text-11-medium text-text-weaker uppercase tracking-wider">待发送消息</span>
                  <Show when={userQueueInflight() > 0}>
                    <span class="text-11-regular text-text-weaker">{userQueueInflight()} 条处理中</span>
                  </Show>
                  <Show when={userQueueInflight() === 0}>
                    <span class="text-11-regular text-text-weaker">{userQueueItems().length} 条等待中</span>
                  </Show>
                </div>
                <div class="flex flex-col gap-0.5">
                  <For each={userQueueItems()}>
                    {(item) => (
                      <div class="flex items-center gap-2 group rounded px-1.5 py-1 hover:bg-surface-base-hover">
                        <Icon name="arrow-up" class="size-3 text-icon-info-active shrink-0" />
                        <span class="flex-1 truncate text-12-regular text-text-base">{item.label}</span>
                        <span class="text-11-regular text-text-weaker shrink-0">
                          {item.mode === "shell" ? "Shell" : ""}
                        </span>
                        <button
                          type="button"
                          title="置顶"
                          class="opacity-0 group-hover:opacity-100 transition-opacity p-0.5 text-text-weak hover:text-text-strong"
                          onClick={() => void prioritizeUserQueueItem(item.id)}
                        >
                          <Icon name="arrow-up" class="size-3" />
                        </button>
                        <button
                          type="button"
                          title="移除"
                          class="opacity-0 group-hover:opacity-100 transition-opacity p-0.5 text-text-weak hover:text-icon-critical-base"
                          onClick={() => void deleteUserQueueItem(item.id)}
                        >
                          <Icon name="close-small" class="size-3" />
                        </button>
                      </div>
                    )}
                  </For>
                </div>
              </div>
            </Show>
            <Show when={queueItems().length > 0 || queueInflight() > 0}>
              <div>
                <div class="flex items-center justify-between mb-1">
                  <span class="text-11-medium text-text-weaker uppercase tracking-wider">待处理队列</span>
                  <Show when={queueInflight() > 0}>
                    <span class="text-11-regular text-text-weaker">{queueInflight()} 条处理中</span>
                  </Show>
                </div>
                <div class="flex flex-col gap-0.5">
                  <For each={queueItems()}>
                    {(item) => (
                      <div class="flex items-center gap-2 group rounded px-1.5 py-1 hover:bg-surface-base-hover">
                        <span class="flex-1 truncate text-12-regular text-text-base font-mono">{item.label}</span>
                        <span class="text-11-regular text-text-weaker shrink-0">
                          {Math.round((Date.now() - item.queuedAt) / 1000)}s
                        </span>
                        <button
                          type="button"
                          title="置顶"
                          class="opacity-0 group-hover:opacity-100 transition-opacity p-0.5 text-text-weak hover:text-text-strong"
                          onClick={() => void prioritizeQueueItem(item.id)}
                        >
                          <Icon name="arrow-up" class="size-3" />
                        </button>
                        <button
                          type="button"
                          title="移除"
                          class="opacity-0 group-hover:opacity-100 transition-opacity p-0.5 text-text-weak hover:text-icon-critical-base"
                          onClick={() => void deleteQueueItem(item.id)}
                        >
                          <Icon name="close-small" class="size-3" />
                        </button>
                      </div>
                    )}
                  </For>
                </div>
              </div>
            </Show>
          </div>
        </Show>
        <div class="relative p-3 flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 min-w-0 flex-1">
            <Switch>
              <Match when={store.mode === "shell"}>
                <div class="flex items-center gap-2 px-2 h-6">
                  <Icon name="console" size="small" class="text-icon-primary" />
                  <span class="text-12-regular text-text-primary">{language.t("prompt.mode.shell")}</span>
                  <span class="text-12-regular text-text-weak">{language.t("prompt.mode.shell.exit")}</span>
                </div>
              </Match>
              <Match when={store.mode === "normal"}>
                <TooltipKeybind
                  placement="top"
                  gutter={8}
                  title={language.t("command.agent.list")}
                  keybind={command.keybind("agent.cycle")}
                >
                  <Button
                    variant="ghost"
                    class={`capitalize ${local.model.variant.list().length > 0 ? "max-w-full" : "max-w-[120px]"}`}
                    style={{
                      border: `1px solid color-mix(in srgb, ${currentAgentColor() ?? "transparent"} 50%, transparent)`,
                      background: `color-mix(in srgb, ${currentAgentColor() ?? "transparent"} 12%, transparent)`,
                    }}
                    onClick={() => dialog.show(() => <DialogSelectAgent />)}
                  >
                    <span class="truncate">
                      {local.agent.current()?.name ?? language.t("command.agent.list")}
                    </span>
                    <Icon name="chevron-down" size="small" class="shrink-0" />
                  </Button>
                </TooltipKeybind>
                <Show
                  when={providers.paid().length > 0}
                  fallback={
                    <TooltipKeybind
                      placement="top"
                      gutter={8}
                      title={language.t("command.model.choose")}
                      keybind={command.keybind("model.choose")}
                    >
                      <Button
                        as="div"
                        variant="ghost"
                        class="px-2 min-w-0 max-w-[240px]"
                        onClick={() => dialog.show(() => <DialogSelectModelUnpaid />)}
                      >
                        <Show when={local.model.current()?.provider?.id}>
                          <ProviderIcon id={local.model.current()!.provider.id as IconName} class="size-4 shrink-0" />
                        </Show>
                        <span class="truncate">
                          {local.model.current()?.name ?? language.t("dialog.model.select.title")}
                        </span>
                        <Icon name="chevron-down" size="small" class="shrink-0" />
                      </Button>
                    </TooltipKeybind>
                  }
                >
                  <TooltipKeybind
                    placement="top"
                    gutter={8}
                    title={language.t("command.model.choose")}
                    keybind={command.keybind("model.choose")}
                  >
                    <ModelSelectorPopover
                      triggerAs={Button}
                      triggerProps={{ variant: "ghost", class: "min-w-0 max-w-[240px]" }}
                    >
                      <Show when={local.model.current()?.provider?.id}>
                        <ProviderIcon id={local.model.current()!.provider.id as IconName} class="size-4 shrink-0" />
                      </Show>
                      <span class="truncate">
                        {local.model.current()?.name ?? language.t("dialog.model.select.title")}
                      </span>
                      <Icon name="chevron-down" size="small" class="shrink-0" />
                    </ModelSelectorPopover>
                  </TooltipKeybind>
                </Show>
                <Show when={local.model.variant.list().length > 0}>
                  <TooltipKeybind
                    placement="top"
                    gutter={8}
                    title={language.t("command.model.variant.cycle")}
                    keybind={command.keybind("model.variant.cycle")}
                  >
                    <Button
                      data-action="model-variant-cycle"
                      variant="ghost"
                      class="text-text-base _hidden group-hover/prompt-input:inline-block capitalize text-12-regular"
                      onClick={() => local.model.variant.cycle()}
                    >
                      {local.model.variant.current() ?? language.t("common.default")}
                    </Button>
                  </TooltipKeybind>
                </Show>
                <Show when={permission.permissionsEnabled() && params.id}>
                  <TooltipKeybind
                    placement="top"
                    gutter={8}
                    title={language.t("command.permissions.autoaccept.enable")}
                    keybind={command.keybind("permissions.autoaccept")}
                  >
                    <Button
                      variant="ghost"
                      onClick={() => permission.toggleAutoAccept(params.id!, sdk.directory)}
                      classList={{
                        "_hidden group-hover/prompt-input:flex size-6 items-center justify-center": true,
                        "text-text-base": !permission.isAutoAccepting(params.id!, sdk.directory),
                        "hover:bg-surface-success-base": permission.isAutoAccepting(params.id!, sdk.directory),
                      }}
                      aria-label={
                        permission.isAutoAccepting(params.id!, sdk.directory)
                          ? language.t("command.permissions.autoaccept.disable")
                          : language.t("command.permissions.autoaccept.enable")
                      }
                      aria-pressed={permission.isAutoAccepting(params.id!, sdk.directory)}
                    >
                      <Icon
                        name="chevron-double-right"
                        size="small"
                        classList={{ "text-icon-success-base": permission.isAutoAccepting(params.id!, sdk.directory) }}
                      />
                    </Button>
                  </TooltipKeybind>
                </Show>
                <Show when={params.id}>
                  <ContextMenu
                    onOpenChange={(open) => {
                      if (!open) return
                      const count = continuousCount()
                      const fixed = [1, 2, 3, 5, 10]
                      setCustomCount(count != null && !fixed.includes(count) ? String(count) : "")
                    }}
                  >
                    <ContextMenu.Trigger
                      as={Button}
                      variant="ghost"
                      classList={{
                        "text-text-weak": !continuous(),
                        "!bg-surface-critical-strong !text-on-critical-strong ring-2 ring-text-on-critical-strong ring-offset-1 ring-offset-surface-base": continuous(),
                      }}
                      aria-pressed={continuous()}
                      onClick={() => {
                        const checked = !continuous()
                        void sdk.client.session.update({
                          directory: sdk.directory,
                          sessionID: params.id!,
                          continuous: checked,
                          continuousCount: checked ? null : undefined,
                          workflowID: checked ? null : undefined,
                        })
                      }}
                    >
                      <span>{language.t("prompt.continuousConversation.label")}</span>
                      <Show when={continuousCount() != null}>
                        <span class="ml-0.5 opacity-80">({continuousCount()})</span>
                      </Show>
                    </ContextMenu.Trigger>
                    <ContextMenu.Portal>
                      <ContextMenu.Content>
                        <ContextMenu.RadioGroup
                          value={continuousCount() == null ? "unlimited" : String(continuousCount())}
                          onChange={(value) => {
                            const count = value === "unlimited" ? null : Number(value)
                            void sdk.client.session.update({
                              directory: sdk.directory,
                              sessionID: params.id!,
                              continuous: true,
                              continuousCount: count,
                              workflowID: null,
                            })
                          }}
                        >
                          <ContextMenu.RadioItem value="unlimited">
                            <ContextMenu.ItemLabel>
                              {language.t("prompt.continuousConversation.unlimited")}
                            </ContextMenu.ItemLabel>
                            <ContextMenu.ItemIndicator>
                              <Icon name="check-small" size="small" class="text-icon-weak" />
                            </ContextMenu.ItemIndicator>
                          </ContextMenu.RadioItem>
                          <ContextMenu.Separator />
                          <For each={[1, 2, 3, 5, 10]}>
                            {(count) => (
                              <ContextMenu.RadioItem value={String(count)}>
                                <ContextMenu.ItemLabel>
                                  {language.t("prompt.continuousConversation.times", { count })}
                                </ContextMenu.ItemLabel>
                                <ContextMenu.ItemIndicator>
                                  <Icon name="check-small" size="small" class="text-icon-weak" />
                                </ContextMenu.ItemIndicator>
                              </ContextMenu.RadioItem>
                            )}
                          </For>
                        </ContextMenu.RadioGroup>
                        <ContextMenu.Separator />
                        <div
                          class="px-2 py-1.5 flex items-center gap-2"
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span class="text-12-regular text-text-base whitespace-nowrap">
                            {language.t("prompt.continuousConversation.custom")}
                          </span>
                          <input
                            type="number"
                            min={1}
                            max={999}
                            step={1}
                            placeholder={language.t("prompt.continuousConversation.customPlaceholder")}
                            class="w-16 h-6 px-1.5 text-12-regular bg-surface-base rounded border border-border-weak-base focus:outline-none focus:border-icon-info-active"
                            value={customCount()}
                            onInput={(e) => setCustomCount(e.currentTarget.value)}
                            onKeyDown={(e) => {
                              e.stopPropagation()
                              if (e.key !== "Enter") return
                              const count = Number(customCount())
                              if (!Number.isInteger(count) || count < 1 || count > 999) return
                              e.currentTarget.blur()
                              void sdk.client.session.update({
                                directory: sdk.directory,
                                sessionID: params.id!,
                                continuous: true,
                                continuousCount: count,
                                workflowID: null,
                              })
                            }}
                          />
                        </div>
                      </ContextMenu.Content>
                    </ContextMenu.Portal>
                  </ContextMenu>
                </Show>
                <Show when={params.id && (workflows()?.length ?? 0) > 0}>
                  <DropdownMenu gutter={6} placement="top-start">
                    <DropdownMenu.Trigger
                      as={Button}
                      variant="ghost"
                      size="small"
                      class="gap-1"
                      classList={{
                        "text-text-weak": !workflowID(),
                        "!text-on-info-strong ring-2 ring-text-on-info-strong ring-offset-1 ring-offset-surface-base": !!workflowID(),
                      }}
                    >
                      <Icon
                        name="checklist"
                        size="small"
                        classList={{
                          "text-icon-weak-base": !workflowID(),
                          "text-on-info-strong": !!workflowID(),
                        }}
                      />
                      <span>
                        {workflows()?.find((w) => w.id === workflowID())?.name ?? language.t("prompt.workflow.label")}
                      </span>
                      <Icon name="chevron-down" size="small" />
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content>
                        <DropdownMenu.RadioGroup
                          value={workflowID() ?? ""}
                          onChange={(value) => {
                            const id = value as string
                            if (!id) {
                              void sdk.client.session.update({
                                directory: sdk.directory,
                                sessionID: params.id!,
                                workflowID: null,
                              })
                            } else {
                              void sdk.client.session.update({
                                directory: sdk.directory,
                                sessionID: params.id!,
                                continuous: false,
                                workflowID: id,
                              })
                            }
                          }}
                        >
                          <DropdownMenu.RadioItem value="">
                            <DropdownMenu.ItemLabel>{language.t("prompt.workflow.none")}</DropdownMenu.ItemLabel>
                            <DropdownMenu.ItemIndicator>
                              <Icon name="check-small" size="small" class="text-icon-weak" />
                            </DropdownMenu.ItemIndicator>
                          </DropdownMenu.RadioItem>
                          <DropdownMenu.Separator />
                          <DropdownMenu.GroupLabel>{language.t("prompt.workflow.label")}</DropdownMenu.GroupLabel>
                          <For each={workflows()}>
                            {(w) => (
                              <DropdownMenu.RadioItem value={w.id}>
                                <DropdownMenu.ItemLabel>
                                  {w.name} ({w.steps} {language.t("prompt.workflow.steps")})
                                </DropdownMenu.ItemLabel>
                                <DropdownMenu.ItemIndicator>
                                  <Icon name="check-small" size="small" class="text-icon-weak" />
                                </DropdownMenu.ItemIndicator>
                              </DropdownMenu.RadioItem>
                            )}
                          </For>
                        </DropdownMenu.RadioGroup>
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu>
                </Show>

              </Match>
            </Switch>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept={ACCEPTED_FILE_TYPES.join(",")}
              class="hidden"
              onChange={(e) => {
                const file = e.currentTarget.files?.[0]
                if (file) addImageAttachment(file)
                e.currentTarget.value = ""
              }}
            />
            <div class="flex items-center gap-1 mr-1">
              <SessionContextUsage />
              <Show when={store.mode === "normal"}>
                <Show when={params.id}>
                  <Button
                    variant="ghost"
                    size="small"
                    class="text-text-weak"
                    classList={{ "text-text-strong": selectedSkills().length > 0 }}
                    onClick={() =>
                      dialog.show(() => (
                        <SkillSelector
                          selected={selectedSkills()}
                          onChange={setSelectedSkills}
                          onClose={() => dialog.close()}
                          label={language.t("prompt.skill.selector.label")}
                          emptyLabel={language.t("prompt.skill.selector.empty")}
                          searchPlaceholder={language.t("prompt.skill.selector.searchPlaceholder")}
                          previewLabel={language.t("prompt.skill.selector.preview")}
                          previewHint={language.t("prompt.skill.selector.previewHint")}
                          loadMoreLabel={(remain) => language.t("prompt.skill.selector.loadMore", { remain })}
                          clearLabel={language.t("prompt.skill.selector.clear")}
                          selectedCountLabel={(count) => language.t("prompt.skill.selector.selectedCount", { count })}
                          totalCountLabel={(count) => language.t("prompt.skill.selector.totalCount", { count })}
                        />
                      ))
                    }
                  >
                    <span>{language.t("prompt.skill.selector.label")}</span>
                    <Show when={selectedSkills().length > 0}>
                      <span class="ml-1 px-1.5 py-0.5 rounded-full bg-icon-info-base text-white text-10-medium leading-none">
                        {selectedSkills().length}
                      </span>
                    </Show>
                  </Button>
                </Show>
                <DropdownMenu>
                  <Tooltip placement="top" value="快捷模板">
                    <DropdownMenu.Trigger
                      as={Button}
                      variant="ghost"
                      size="small"
                      class="text-text-weak"
                    >
                      模板
                    </DropdownMenu.Trigger>
                  </Tooltip>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content>
                      <For each={TEMPLATES}>
                        {(item) => (
                          <DropdownMenu.Item onSelect={() => insertTemplate(item.text)}>
                            <DropdownMenu.ItemLabel>{item.label}</DropdownMenu.ItemLabel>
                          </DropdownMenu.Item>
                        )}
                      </For>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu>
                <Tooltip placement="top" value="优化当前输入">
                  <Button
                    variant="ghost"
                    size="small"
                    disabled={optimizing() || !promptText().trim()}
                    onClick={() => void optimizePrompt()}
                    class="text-text-weak"
                  >
                    {optimizing() ? "优化中..." : "优化"}
                  </Button>
                </Tooltip>
                <Tooltip placement="top" value={language.t("prompt.action.attachFile")}>
                  <IconButton
                    type="button"
                    icon="photo"
                    variant="ghost"
                    class="size-6"
                    onClick={() => fileInputRef.click()}
                    aria-label={language.t("prompt.action.attachFile")}
                  />
                </Tooltip>
              </Show>
              <Show when={queueTotal() > 0}>
                <Tooltip placement="top" value="消息队列">
                  <button
                    type="button"
                    class="relative flex items-center justify-center size-6 text-text-weak hover:text-text-strong transition-colors"
                    classList={{ "text-icon-warning-base!": queueOpen() }}
                    onClick={() => setQueueOpen((v) => !v)}
                  >
                    <Icon name="checklist" class="size-4" />
                    <span class="absolute -top-1.5 -right-1.5 min-w-[14px] h-[14px] px-0.5 rounded-full bg-icon-warning-base text-[9px] text-white flex items-center justify-center font-medium leading-none">
                      {queueTotal()}
                    </span>
                  </button>
                </Tooltip>
              </Show>
            </div>
            <Tooltip
              placement="top"
              inactive={!prompt.dirty() && !working() && contextCount() === 0}
              value={
                <Switch>
                  <Match when={working() && prompt.dirty()}>
                    <div class="flex items-center gap-2">
                      <span>加入队列</span>
                      <Icon name="enter" size="small" class="text-icon-base" />
                    </div>
                  </Match>
                  <Match when={working()}>
                    <div class="flex items-center gap-2">
                      <span>{language.t("prompt.action.stop")}</span>
                      <span class="text-icon-base text-12-medium text-[10px]!">{language.t("common.key.esc")}</span>
                    </div>
                  </Match>
                  <Match when={true}>
                    <div class="flex items-center gap-2">
                      <span>{language.t("prompt.action.send")}</span>
                      <Icon name="enter" size="small" class="text-icon-base" />
                    </div>
                  </Match>
                </Switch>
              }
            >
              <IconButton
                type="submit"
                disabled={!prompt.dirty() && !working() && contextCount() === 0}
                icon={working() && !prompt.dirty() ? "stop" : "arrow-up"}
                variant="primary"
                class="size-6 rounded-md"
                aria-label={working() ? language.t("prompt.action.stop") : language.t("prompt.action.send")}
              />
            </Tooltip>
          </div>
        </div>
      </form>
    </div>
  )
}
