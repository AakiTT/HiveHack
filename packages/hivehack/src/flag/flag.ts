function truthy(key: string) {
  const value = process.env[key]?.toLowerCase()
  return value === "true" || value === "1"
}

export namespace Flag {
  export const HIVEHACK_AUTO_SHARE = truthy("HIVEHACK_AUTO_SHARE")
  export const HIVEHACK_GIT_BASH_PATH = process.env["HIVEHACK_GIT_BASH_PATH"]
  export const HIVEHACK_CONFIG = process.env["HIVEHACK_CONFIG"]
  export declare const HIVEHACK_CONFIG_DIR: string | undefined
  export const HIVEHACK_CONFIG_CONTENT = process.env["HIVEHACK_CONFIG_CONTENT"]
  export const HIVEHACK_DISABLE_AUTOUPDATE = truthy("HIVEHACK_DISABLE_AUTOUPDATE")
  export const HIVEHACK_DISABLE_PRUNE = truthy("HIVEHACK_DISABLE_PRUNE")
  export const HIVEHACK_DISABLE_TERMINAL_TITLE = truthy("HIVEHACK_DISABLE_TERMINAL_TITLE")
  export const HIVEHACK_PERMISSION = process.env["HIVEHACK_PERMISSION"]
  export const HIVEHACK_DISABLE_DEFAULT_PLUGINS = truthy("HIVEHACK_DISABLE_DEFAULT_PLUGINS")
  export const HIVEHACK_DISABLE_LSP_DOWNLOAD = truthy("HIVEHACK_DISABLE_LSP_DOWNLOAD")
  export const HIVEHACK_ENABLE_EXPERIMENTAL_MODELS = truthy("HIVEHACK_ENABLE_EXPERIMENTAL_MODELS")
  export const HIVEHACK_DISABLE_AUTOCOMPACT = truthy("HIVEHACK_DISABLE_AUTOCOMPACT")
  export const HIVEHACK_DISABLE_MODELS_FETCH = truthy("HIVEHACK_DISABLE_MODELS_FETCH")
  export const HIVEHACK_DISABLE_CLAUDE_CODE = truthy("HIVEHACK_DISABLE_CLAUDE_CODE")
  export const HIVEHACK_DISABLE_CLAUDE_CODE_PROMPT =
    HIVEHACK_DISABLE_CLAUDE_CODE || truthy("HIVEHACK_DISABLE_CLAUDE_CODE_PROMPT")
  export const HIVEHACK_DISABLE_CLAUDE_CODE_SKILLS =
    HIVEHACK_DISABLE_CLAUDE_CODE || truthy("HIVEHACK_DISABLE_CLAUDE_CODE_SKILLS")
  export const HIVEHACK_DISABLE_EXTERNAL_SKILLS =
    HIVEHACK_DISABLE_CLAUDE_CODE_SKILLS || truthy("HIVEHACK_DISABLE_EXTERNAL_SKILLS")
  export declare const HIVEHACK_DISABLE_PROJECT_CONFIG: boolean
  export const HIVEHACK_FAKE_VCS = process.env["HIVEHACK_FAKE_VCS"]
  export declare const HIVEHACK_CLIENT: string
  export const HIVEHACK_SERVER_PASSWORD = process.env["HIVEHACK_SERVER_PASSWORD"]
  export const HIVEHACK_SERVER_USERNAME = process.env["HIVEHACK_SERVER_USERNAME"]

  // Experimental
  export const HIVEHACK_EXPERIMENTAL = truthy("HIVEHACK_EXPERIMENTAL")
  export const HIVEHACK_EXPERIMENTAL_FILEWATCHER = truthy("HIVEHACK_EXPERIMENTAL_FILEWATCHER")
  export const HIVEHACK_EXPERIMENTAL_DISABLE_FILEWATCHER = truthy("HIVEHACK_EXPERIMENTAL_DISABLE_FILEWATCHER")
  export const HIVEHACK_EXPERIMENTAL_ICON_DISCOVERY =
    HIVEHACK_EXPERIMENTAL || truthy("HIVEHACK_EXPERIMENTAL_ICON_DISCOVERY")

  const copy = process.env["HIVEHACK_EXPERIMENTAL_DISABLE_COPY_ON_SELECT"]
  export const HIVEHACK_EXPERIMENTAL_DISABLE_COPY_ON_SELECT =
    copy === undefined ? process.platform === "win32" : truthy("HIVEHACK_EXPERIMENTAL_DISABLE_COPY_ON_SELECT")
  export const HIVEHACK_ENABLE_EXA =
    truthy("HIVEHACK_ENABLE_EXA") || HIVEHACK_EXPERIMENTAL || truthy("HIVEHACK_EXPERIMENTAL_EXA")
  export const HIVEHACK_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS = number(
    "HIVEHACK_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS",
  )
  export const HIVEHACK_EXPERIMENTAL_LLM_TIMEOUT_MS = number("HIVEHACK_EXPERIMENTAL_LLM_TIMEOUT_MS")
  export const HIVEHACK_EXPERIMENTAL_TOOL_TIMEOUT_MS = number("HIVEHACK_EXPERIMENTAL_TOOL_TIMEOUT_MS")
  export const HIVEHACK_EXPERIMENTAL_TASK_TIMEOUT_MS = number("HIVEHACK_EXPERIMENTAL_TASK_TIMEOUT_MS")
  export const HIVEHACK_EXPERIMENTAL_GENERATE_TIMEOUT_MS = number("HIVEHACK_EXPERIMENTAL_GENERATE_TIMEOUT_MS")
  export const HIVEHACK_EXPERIMENTAL_HACKBROWSER_TIMEOUT_MS = number("HIVEHACK_EXPERIMENTAL_HACKBROWSER_TIMEOUT_MS")
  export const HIVEHACK_EXPERIMENTAL_OUTPUT_TOKEN_MAX = number("HIVEHACK_EXPERIMENTAL_OUTPUT_TOKEN_MAX")
  export const HIVEHACK_EXPERIMENTAL_OXFMT = HIVEHACK_EXPERIMENTAL || truthy("HIVEHACK_EXPERIMENTAL_OXFMT")
  export const HIVEHACK_EXPERIMENTAL_LSP_TY = truthy("HIVEHACK_EXPERIMENTAL_LSP_TY")
  export const HIVEHACK_EXPERIMENTAL_LSP_TOOL =
    HIVEHACK_EXPERIMENTAL || truthy("HIVEHACK_EXPERIMENTAL_LSP_TOOL")
  export const HIVEHACK_DISABLE_FILETIME_CHECK = truthy("HIVEHACK_DISABLE_FILETIME_CHECK")
  export const HIVEHACK_EXPERIMENTAL_PLAN_MODE =
    HIVEHACK_EXPERIMENTAL || truthy("HIVEHACK_EXPERIMENTAL_PLAN_MODE")
  export const HIVEHACK_EXPERIMENTAL_MARKDOWN = truthy("HIVEHACK_EXPERIMENTAL_MARKDOWN")
  export const HIVEHACK_MODELS_URL = process.env["HIVEHACK_MODELS_URL"]
  export const HIVEHACK_MODELS_PATH = process.env["HIVEHACK_MODELS_PATH"]

  function number(key: string) {
    const value = process.env[key]
    if (!value) return undefined
    const parsed = Number(value)
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined
  }
}

// Dynamic getter for HIVEHACK_DISABLE_PROJECT_CONFIG
// This must be evaluated at access time, not module load time,
// because external tooling may set this env var at runtime
Object.defineProperty(Flag, "HIVEHACK_DISABLE_PROJECT_CONFIG", {
  get() {
    return truthy("HIVEHACK_DISABLE_PROJECT_CONFIG")
  },
  enumerable: true,
  configurable: false,
})

// Dynamic getter for HIVEHACK_CONFIG_DIR
// This must be evaluated at access time, not module load time,
// because external tooling may set this env var at runtime
Object.defineProperty(Flag, "HIVEHACK_CONFIG_DIR", {
  get() {
    return process.env["HIVEHACK_CONFIG_DIR"]
  },
  enumerable: true,
  configurable: false,
})

// Dynamic getter for HIVEHACK_CLIENT
// This must be evaluated at access time, not module load time,
// because some commands override the client at runtime
Object.defineProperty(Flag, "HIVEHACK_CLIENT", {
  get() {
    return process.env["HIVEHACK_CLIENT"] ?? "cli"
  },
  enumerable: true,
  configurable: false,
})
