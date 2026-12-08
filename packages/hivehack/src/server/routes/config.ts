import { Hono } from "hono"
import { describeRoute, validator, resolver } from "hono-openapi"
import z from "zod"
import { Config } from "../../config/config"
import { Provider } from "../../provider/provider"
import { mapValues } from "remeda"
import { errors } from "../error"
import { Log } from "../../util/log"
import { lazy } from "../../util/lazy"
import { setMaxTaskConcurrency, taskQueueStats } from "../../session/task-queue"
import { setMaxResponseSize, getMaxResponseSizeMB } from "../../tool/webfetch"
import { setHttpProxy, getHttpProxy } from "../../util/http-proxy"
import { setBashDefaultTimeout, getBashDefaultTimeout, setBashRetry, getBashRetry } from "../../tool/bash"
import { HackbrowserSettings } from "../../tool/hackbrowser-settings"
import { LoggingSettings } from "../../util/logging-settings"
import path from "path"
import { Database } from "../../storage/db"
import { Global } from "../../global"

const log = Log.create({ service: "server" })

const webListenPath = path.join(Global.Path.data, "web-listen.json")

async function readWebListen() {
  const defaults = { host: "0.0.0.0", port: 5555 }
  const file = Bun.file(webListenPath)
  if (!(await file.exists())) return defaults
  const json = await file.json().catch(() => defaults) as { host?: string; port?: number }
  return { host: json.host ?? defaults.host, port: json.port ?? defaults.port }
}

async function writeWebListen(host: string, port: number) {
  await Bun.write(webListenPath, JSON.stringify({ host, port }, null, 2))
}

export const ConfigRoutes = lazy(() =>
  new Hono()
    .get(
      "/",
      describeRoute({
        summary: "Get configuration",
        description: "Retrieve the current HiveHack configuration settings and preferences.",
        operationId: "config.get",
        responses: {
          200: {
            description: "Get config info",
            content: {
              "application/json": {
                schema: resolver(Config.Info),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json(await Config.get())
      },
    )
    .patch(
      "/",
      describeRoute({
        summary: "Update configuration",
        description: "Update HiveHack configuration settings and preferences.",
        operationId: "config.update",
        responses: {
          200: {
            description: "Successfully updated config",
            content: {
              "application/json": {
                schema: resolver(Config.Info),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("json", Config.Info),
      async (c) => {
        const config = c.req.valid("json")
        await Config.update(config)
        return c.json(config)
      },
    )
    .get(
      "/providers",
      describeRoute({
        summary: "List config providers",
        description: "Get a list of all configured AI providers and their default models.",
        operationId: "config.providers",
        responses: {
          200: {
            description: "List of providers",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    providers: Provider.Info.array(),
                    default: z.record(z.string(), z.string()),
                  }),
                ),
              },
            },
          },
        },
      }),
      async (c) => {
        using _ = log.time("providers")
        const providers = await Provider.list().then((x) => mapValues(x, (item) => item))
        return c.json({
          providers: Object.values(providers),
          default: mapValues(providers, (item) => Provider.sort(Object.values(item.models))[0].id),
        })
      },
    )
    .put(
      "/task-concurrency",
      describeRoute({
        summary: "Set task concurrency limit",
        description: "Update the maximum number of concurrent tasks (subagent sessions).",
        operationId: "config.taskConcurrency",
        responses: {
          200: { description: "Updated" },
          ...errors(400),
        },
      }),
      validator("json", z.object({ max: z.number().int().min(1).max(50) })),
      async (c) => {
        const { max } = c.req.valid("json")
        setMaxTaskConcurrency(max)
        return c.json({ ...taskQueueStats(), max })
      },
    )
    .put(
      "/max-response-size",
      describeRoute({
        summary: "Set max response size limit",
        description: "Update the maximum response size for webfetch tool (in MB).",
        operationId: "config.maxResponseSize",
        responses: {
          200: { description: "Updated" },
          ...errors(400),
        },
      }),
      validator("json", z.object({ maxMB: z.number().int().min(1).max(100) })),
      async (c) => {
        const { maxMB } = c.req.valid("json")
        setMaxResponseSize(maxMB)
        return c.json({ maxMB: getMaxResponseSizeMB() })
      },
    )
    .get(
      "/http-proxy",
      describeRoute({
        summary: "Get HTTP proxy",
        description: "Get the current HTTP proxy URL used for tool requests (webfetch, websearch).",
        operationId: "config.httpProxy.get",
        responses: {
          200: {
            description: "Current proxy",
            content: {
              "application/json": {
                schema: resolver(z.object({ proxy: z.string().optional() })),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json({ proxy: getHttpProxy() })
      },
    )
    .get(
      "/bash-timeout",
      describeRoute({
        summary: "Get bash timeout settings",
        description: "Get the current bash default timeout and retry settings.",
        operationId: "config.bashTimeout.get",
        responses: {
          200: {
            description: "Current bash timeout settings",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    timeoutMs: z.number(),
                    retryOnTimeout: z.boolean(),
                    maxRetries: z.number(),
                  }),
                ),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json({ timeoutMs: getBashDefaultTimeout(), ...getBashRetry() })
      },
    )
    .put(
      "/bash-timeout",
      describeRoute({
        summary: "Set bash timeout settings",
        description: "Update the bash default timeout (ms) and retry-on-timeout settings.",
        operationId: "config.bashTimeout.set",
        responses: {
          200: { description: "Updated" },
          ...errors(400),
        },
      }),
      validator(
        "json",
        z.object({
          timeoutMs: z.number().int().min(5000).max(3_600_000),
          retryOnTimeout: z.boolean(),
          maxRetries: z.number().int().min(1).max(10),
        }),
      ),
      async (c) => {
        const { timeoutMs, retryOnTimeout, maxRetries } = c.req.valid("json")
        setBashDefaultTimeout(timeoutMs)
        setBashRetry({ enabled: retryOnTimeout, maxRetries })
        return c.json({ timeoutMs: getBashDefaultTimeout(), retryOnTimeout, maxRetries })
      },
    )
    .put(
      "/http-proxy",
      describeRoute({
        summary: "Set HTTP proxy",
        description:
          "Set an HTTP proxy URL for tool requests. When configured, failed connections will be retried through this proxy.",
        operationId: "config.httpProxy.set",
        responses: {
          200: { description: "Updated" },
          ...errors(400),
        },
      }),
      validator("json", z.object({ proxy: z.string().optional() })),
      async (c) => {
        const { proxy } = c.req.valid("json")
        setHttpProxy(proxy)
        return c.json({ proxy: getHttpProxy() })
      },
    )
    .get(
      "/web-listen",
      describeRoute({
        summary: "Get web listen address",
        description: "Get the configured host and port for the web UI server.",
        operationId: "config.webListen.get",
        responses: {
          200: {
            description: "Current web listen config",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({ host: z.string(), port: z.number() }),
                ),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json(await readWebListen())
      },
    )
    .put(
      "/web-listen",
      describeRoute({
        summary: "Set web listen address",
        description: "Set the host and port for the web UI server. Takes effect after restart.",
        operationId: "config.webListen.set",
        responses: {
          200: { description: "Updated" },
          ...errors(400),
        },
      }),
      validator(
        "json",
        z.object({
          host: z.string().min(1),
          port: z.number().int().min(1).max(65535),
        }),
      ),
      async (c) => {
        const { host, port } = c.req.valid("json")
        await writeWebListen(host, port)
        return c.json({ host, port })
      },
    )
    .get(
      "/hackbrowser",
      describeRoute({
        summary: "Get HackBrowser crawler setting",
        description: "Get whether the HackBrowser autonomous crawler tool is enabled for agents.",
        operationId: "config.hackbrowser.get",
        responses: {
          200: {
            description: "Current HackBrowser setting",
            content: {
              "application/json": {
                schema: resolver(z.object({ enabled: z.boolean() })),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json(await HackbrowserSettings.get())
      },
    )
    .put(
      "/hackbrowser",
      describeRoute({
        summary: "Set HackBrowser crawler setting",
        description: "Enable or disable the HackBrowser autonomous crawler tool for agents.",
        operationId: "config.hackbrowser.set",
        responses: {
          200: { description: "Updated" },
          ...errors(400),
        },
      }),
      validator("json", z.object({ enabled: z.boolean() })),
      async (c) => {
        const { enabled } = c.req.valid("json")
        await HackbrowserSettings.setEnabled(enabled)
        return c.json({ enabled })
      },
    )
    .get(
      "/logging",
      describeRoute({
        summary: "Get logging setting",
        description: "Get whether file logging is disabled. When disabled, no log files are written to the log directory.",
        operationId: "config.logging.get",
        responses: {
          200: {
            description: "Current logging setting",
            content: {
              "application/json": {
                schema: resolver(z.object({ disabled: z.boolean() })),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json(await LoggingSettings.get())
      },
    )
    .put(
      "/logging",
      describeRoute({
        summary: "Set logging setting",
        description:
          "Enable or disable file logging. When disabled, no log files are written to the log directory. Takes effect immediately.",
        operationId: "config.logging.set",
        responses: {
          200: { description: "Updated" },
          ...errors(400),
        },
      }),
      validator("json", z.object({ disabled: z.boolean() })),
      async (c) => {
        const { disabled } = c.req.valid("json")
        await LoggingSettings.setDisabled(disabled)
        Log.setDisabled(disabled)
        if (!disabled && process.env["HIVEHACK_VERBOSE"] !== "1") {
          await Log.init({ print: false })
        }
        return c.json({ disabled })
      },
    )
    .get(
      "/projects-path",
      describeRoute({
        summary: "Get projects directory",
        description: "Get the current projects storage directory, its default value, and whether an env override is active.",
        operationId: "config.projectsPath.get",
        responses: {
          200: {
            description: "Current projects path config",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    path: z.string(),
                    default: z.string(),
                    envOverride: z.boolean(),
                  }),
                ),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json({
          path: Global.Path.projects,
          default: Global.Projects.defaultPath(),
          envOverride: Global.Projects.envOverride(),
        })
      },
    )
    .put(
      "/projects-path",
      describeRoute({
        summary: "Set projects directory",
        description:
          "Set the projects storage directory. Persisted across restarts and effective immediately for newly created projects. Empty path resets to the default.",
        operationId: "config.projectsPath.set",
        responses: {
          200: {
            description: "Updated",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    path: z.string(),
                    default: z.string(),
                    envOverride: z.boolean(),
                  }),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("json", z.object({ path: z.string() })),
      async (c) => {
        const { path: dir } = c.req.valid("json")
        if (Global.Projects.envOverride()) {
          return c.json(
            { message: "项目路径已被环境变量 HIVEHACK_PROJECTS_PATH 覆盖，无法通过界面修改" },
            400,
          )
        }
        const trimmed = dir.trim()
        if (trimmed && !path.isAbsolute(trimmed)) {
          return c.json({ message: "路径必须是绝对路径" }, 400)
        }
        try {
          await Global.Projects.set(trimmed)
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e)
          return c.json({ message: `无法使用该路径: ${message}` }, 400)
        }
        return c.json({
          path: Global.Path.projects,
          default: Global.Projects.defaultPath(),
          envOverride: false,
        })
      },
    )
    .post(
      "/database/reset",
      describeRoute({
        summary: "Reset database",
        description: "Back up the current local database, remove it, and initialize a fresh database.",
        operationId: "config.database.reset",
        responses: {
          200: {
            description: "Database reset",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    path: z.string(),
                    backup: z.string().optional(),
                    resetAt: z.string(),
                  }),
                ),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json(Database.reset())
      },
    )
    .get(
      "/tools/status",
      describeRoute({
        summary: "Check status of common tools",
        description: "Verify if common security tools (nmap, nuclei, sqlmap, etc.) are installed on the system.",
        operationId: "config.toolsStatus",
        responses: {
          200: {
            description: "Status of common tools",
          },
        },
      }),
      async (c) => {
        const toolsList = [
          {
            name: "nmap",
            description: "网络发现和安全审计工具 (Port scanning and discovery)",
            linuxInstall: "sudo apt-get install -y nmap",
            macInstall: "brew install nmap",
            winSuggestion: "前往 Nmap 官网下载并安装，并将其安装目录（如 C:\\Program Files (x86)\\Nmap）添加到系统环境变量 PATH 中。"
          },
          {
            name: "nuclei",
            description: "基于模板的快速漏洞扫描器 (Vulnerability scanner)",
            linuxInstall: "go install -v github.com/projectdiscovery/nuclei/v3/cmd/nuclei@latest",
            macInstall: "brew install nuclei",
            winSuggestion: "从 ProjectDiscovery GitHub Releases 下载 nuclei.exe 并添加到系统环境变量 PATH 中。"
          },
          {
            name: "sqlmap",
            description: "自动 SQL 注入和数据库接管工具 (SQL injection testing)",
            linuxInstall: "sudo apt-get install -y sqlmap",
            macInstall: "brew install sqlmap",
            winSuggestion: "使用 pip install sqlmap 安装，或克隆 GitHub 仓库并将目录添加到系统环境变量 PATH 中。"
          },
          {
            name: "subfinder",
            description: "快速子域名发现工具 (Subdomain discovery)",
            linuxInstall: "go install -v github.com/projectdiscovery/subfinder/v2/cmd/subfinder@latest",
            macInstall: "brew install subfinder",
            winSuggestion: "从 ProjectDiscovery GitHub Releases 下载 subfinder.exe 并添加到系统环境变量 PATH 中。"
          },
          {
            name: "httpx",
            description: "多用途 HTTP 探测工具 (HTTP probing)",
            linuxInstall: "go install -v github.com/projectdiscovery/httpx/cmd/httpx@latest",
            macInstall: "brew install httpx",
            winSuggestion: "从 ProjectDiscovery GitHub Releases 下载 httpx.exe 并添加到系统环境变量 PATH 中。"
          },
          {
            name: "dirsearch",
            description: "Web 目录/路径扫描工具 (Directory/File scanner)",
            linuxInstall: "sudo apt-get install -y dirsearch",
            macInstall: "brew install dirsearch",
            winSuggestion: "使用 pip install dirsearch 安装，或克隆 GitHub 仓库并添加到系统环境变量 PATH 中。"
          },
          {
            name: "ffuf",
            description: "快速 Web 模糊测试工具 (Web fuzzing tool)",
            linuxInstall: "sudo apt-get install -y ffuf",
            macInstall: "brew install ffuf",
            winSuggestion: "从 ffuf GitHub Releases 下载 ffuf.exe 并添加到系统环境变量 PATH 中。"
          },
          {
            name: "git",
            description: "版本控制系统 (Version control system)",
            linuxInstall: "sudo apt-get install -y git",
            macInstall: "brew install git",
            winSuggestion: "从 Git 官网下载并安装，确保在安装时勾选将 Git 添加到系统 PATH 中。"
          },
          {
            name: "python",
            description: "Python3 解释器 (Python interpreter)",
            linuxInstall: "sudo apt-get install -y python3 python3-pip",
            macInstall: "brew install python",
            winSuggestion: "从 Python 官网下载并安装，并确保勾选 'Add Python to PATH'。"
          },
          {
            name: "playwright",
            description: "浏览器自动化测试框架，支持智能体网页爬取、登录、动态审计与漏洞捕获等功能 (Browser automation framework)",
            linuxInstall: `npm install --prefix ${Global.Path.data} playwright && npx playwright install chromium`,
            macInstall: `npm install --prefix ${Global.Path.data} playwright && npx playwright install chromium`,
            winSuggestion: `npm install --prefix "${Global.Path.data}" playwright && npx playwright install chromium`
          }
        ];

        const results = [];
        for (const tool of toolsList) {
          let isInstalled = false;
          let path = "";
          try {
            if (tool.name === "playwright") {
              let playwrightOk = false;
              let resolvedPath = "";
              for (const from of [Global.Path.bin, Global.Path.data, process.cwd()]) {
                try {
                  const res = await Bun.resolve("playwright", from);
                  if (res) {
                    playwrightOk = true;
                    resolvedPath = res;
                    break;
                  }
                } catch {
                  // try next
                }
              }
              isInstalled = playwrightOk;
              path = resolvedPath;
            } else {
              const foundPath = Bun.which(tool.name);
              if (foundPath) {
                isInstalled = true;
                path = foundPath;
              } else if (tool.name === "python") {
                const foundPath3 = Bun.which("python3");
                if (foundPath3) {
                  isInstalled = true;
                  path = foundPath3;
                }
              }
            }
          } catch (e) {
            // ignore
          }
          results.push({
            ...tool,
            isInstalled,
            path,
            platform: process.platform,
          });
        }
        return c.json(results);
      },
    ),
)
