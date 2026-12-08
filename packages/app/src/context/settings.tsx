import { createStore, reconcile } from "solid-js/store"
import { createEffect, createMemo } from "solid-js"
import { createSimpleContext } from "@hivehack-io/ui/context"
import { persisted } from "@/utils/persist"

export interface NotificationSettings {
  agent: boolean
  permissions: boolean
  errors: boolean
  vulnerability: boolean
  vulnerabilityPopup: boolean
  vulnerabilityMinSeverity: "critical" | "high" | "medium" | "low" | "info"
}

export interface SoundSettings {
  agentEnabled: boolean
  agent: string
  permissionsEnabled: boolean
  permissions: string
  errorsEnabled: boolean
  errors: string
  vulnerabilityEnabled: boolean
  vulnerability: string
}

export interface Settings {
  general: {
    autoSave: boolean
    releaseNotes: boolean
    maxTaskConcurrency: number
    maxResponseSize: number
    httpProxy: string
    bashTimeoutMins: number
    bashRetryOnTimeout: boolean
    bashMaxRetries: number
    webHost: string
    webPort: number
    projectsPath: string
  }
  appearance: {
    fontSize: number
    font: string
  }
  keybinds: Record<string, string>
  permissions: {
    autoApprove: boolean
    countdownEnabled: boolean
    countdownDuration: number
  }
  notifications: NotificationSettings
  sounds: SoundSettings
}

const defaultSettings: Settings = {
  general: {
    autoSave: true,
    releaseNotes: true,
    maxTaskConcurrency: 25,
    maxResponseSize: 5,
    httpProxy: "",
    bashTimeoutMins: 5,
    bashRetryOnTimeout: false,
    bashMaxRetries: 3,
    webHost: "0.0.0.0",
    webPort: 5555,
    projectsPath: "",
  },
  appearance: {
    fontSize: 14,
    font: "ibm-plex-mono",
  },
  keybinds: {},
  permissions: {
    autoApprove: false,
    countdownEnabled: true,
    countdownDuration: 3,
  },
  notifications: {
    agent: true,
    permissions: true,
    errors: false,
    vulnerability: true,
    vulnerabilityPopup: true,
    vulnerabilityMinSeverity: "high" as const,
  },
  sounds: {
    agentEnabled: true,
    agent: "staplebops-01",
    permissionsEnabled: true,
    permissions: "staplebops-02",
    errorsEnabled: true,
    errors: "nope-03",
    vulnerabilityEnabled: true,
    vulnerability: "alert-01",
  },
}

const monoFallback =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace'

const monoFonts: Record<string, string> = {
  "ibm-plex-mono": `"IBM Plex Mono", "IBM Plex Mono Fallback", ${monoFallback}`,
  "cascadia-code": `"Cascadia Code Nerd Font", "Cascadia Code NF", "Cascadia Mono NF", "IBM Plex Mono", "IBM Plex Mono Fallback", ${monoFallback}`,
  "fira-code": `"Fira Code Nerd Font", "FiraMono Nerd Font", "FiraMono Nerd Font Mono", "IBM Plex Mono", "IBM Plex Mono Fallback", ${monoFallback}`,
  hack: `"Hack Nerd Font", "Hack Nerd Font Mono", "IBM Plex Mono", "IBM Plex Mono Fallback", ${monoFallback}`,
  inconsolata: `"Inconsolata Nerd Font", "Inconsolata Nerd Font Mono","IBM Plex Mono", "IBM Plex Mono Fallback", ${monoFallback}`,
  "intel-one-mono": `"Intel One Mono Nerd Font", "IntoneMono Nerd Font", "IntoneMono Nerd Font Mono", "IBM Plex Mono", "IBM Plex Mono Fallback", ${monoFallback}`,
  iosevka: `"Iosevka Nerd Font", "Iosevka Nerd Font Mono", "IBM Plex Mono", "IBM Plex Mono Fallback", ${monoFallback}`,
  "jetbrains-mono": `"JetBrains Mono Nerd Font", "JetBrainsMono Nerd Font Mono", "JetBrainsMonoNL Nerd Font", "JetBrainsMonoNL Nerd Font Mono", "IBM Plex Mono", "IBM Plex Mono Fallback", ${monoFallback}`,
  "meslo-lgs": `"Meslo LGS Nerd Font", "MesloLGS Nerd Font", "MesloLGM Nerd Font", "IBM Plex Mono", "IBM Plex Mono Fallback", ${monoFallback}`,
  "roboto-mono": `"Roboto Mono Nerd Font", "RobotoMono Nerd Font", "RobotoMono Nerd Font Mono", "IBM Plex Mono", "IBM Plex Mono Fallback", ${monoFallback}`,
  "source-code-pro": `"Source Code Pro Nerd Font", "SauceCodePro Nerd Font", "SauceCodePro Nerd Font Mono", "IBM Plex Mono", "IBM Plex Mono Fallback", ${monoFallback}`,
  "ubuntu-mono": `"Ubuntu Mono Nerd Font", "UbuntuMono Nerd Font", "UbuntuMono Nerd Font Mono", "IBM Plex Mono", "IBM Plex Mono Fallback", ${monoFallback}`,
}

export function monoFontFamily(font: string | undefined) {
  return monoFonts[font ?? defaultSettings.appearance.font] ?? monoFonts[defaultSettings.appearance.font]
}

function withFallback<T>(read: () => T | undefined, fallback: T) {
  return createMemo(() => read() ?? fallback)
}

export const { use: useSettings, provider: SettingsProvider } = createSimpleContext({
  name: "Settings",
  init: () => {
    const [store, setStore, _, ready] = persisted("settings.v3", createStore<Settings>(defaultSettings))

    createEffect(() => {
      if (typeof document === "undefined") return
      document.documentElement.style.setProperty("--font-family-mono", monoFontFamily(store.appearance?.font))
    })

    return {
      ready,
      get current() {
        return store
      },
      general: {
        autoSave: withFallback(() => store.general?.autoSave, defaultSettings.general.autoSave),
        setAutoSave(value: boolean) {
          setStore("general", "autoSave", value)
        },
        releaseNotes: withFallback(() => store.general?.releaseNotes, defaultSettings.general.releaseNotes),
        setReleaseNotes(value: boolean) {
          setStore("general", "releaseNotes", value)
        },
        maxTaskConcurrency: withFallback(() => store.general?.maxTaskConcurrency, defaultSettings.general.maxTaskConcurrency),
        setMaxTaskConcurrency(value: number) {
          setStore("general", "maxTaskConcurrency", Math.max(1, Math.min(50, value)))
        },
        maxResponseSize: withFallback(() => store.general?.maxResponseSize, defaultSettings.general.maxResponseSize),
        setMaxResponseSize(value: number) {
          setStore("general", "maxResponseSize", Math.max(1, Math.min(100, value)))
        },
        httpProxy: withFallback(() => store.general?.httpProxy, defaultSettings.general.httpProxy),
        setHttpProxy(value: string) {
          setStore("general", "httpProxy", value)
        },
        bashTimeoutMins: withFallback(() => store.general?.bashTimeoutMins, defaultSettings.general.bashTimeoutMins),
        setBashTimeoutMins(value: number) {
          setStore("general", "bashTimeoutMins", Math.max(1, Math.min(60, value)))
        },
        bashRetryOnTimeout: withFallback(() => store.general?.bashRetryOnTimeout, defaultSettings.general.bashRetryOnTimeout),
        setBashRetryOnTimeout(value: boolean) {
          setStore("general", "bashRetryOnTimeout", value)
        },
        bashMaxRetries: withFallback(() => store.general?.bashMaxRetries, defaultSettings.general.bashMaxRetries),
        setBashMaxRetries(value: number) {
          setStore("general", "bashMaxRetries", Math.max(1, Math.min(10, value)))
        },
        webHost: withFallback(() => store.general?.webHost, defaultSettings.general.webHost),
        setWebHost(value: string) {
          setStore("general", "webHost", value)
        },
        webPort: withFallback(() => store.general?.webPort, defaultSettings.general.webPort),
        setWebPort(value: number) {
          setStore("general", "webPort", Math.max(1, Math.min(65535, value)))
        },
        projectsPath: withFallback(() => store.general?.projectsPath, defaultSettings.general.projectsPath),
        setProjectsPath(value: string) {
          setStore("general", "projectsPath", value)
        },
      },
      appearance: {
        fontSize: withFallback(() => store.appearance?.fontSize, defaultSettings.appearance.fontSize),
        setFontSize(value: number) {
          setStore("appearance", "fontSize", value)
        },
        font: withFallback(() => store.appearance?.font, defaultSettings.appearance.font),
        setFont(value: string) {
          setStore("appearance", "font", value)
        },
      },
      keybinds: {
        get: (action: string) => store.keybinds?.[action],
        set(action: string, keybind: string) {
          setStore("keybinds", action, keybind)
        },
        reset(action: string) {
          setStore("keybinds", (current) => {
            if (!Object.prototype.hasOwnProperty.call(current, action)) return current
            const next = { ...current }
            delete next[action]
            return next
          })
        },
        resetAll() {
          setStore("keybinds", reconcile({}))
        },
      },
      permissions: {
        autoApprove: withFallback(() => store.permissions?.autoApprove, defaultSettings.permissions.autoApprove),
        setAutoApprove(value: boolean) {
          setStore("permissions", "autoApprove", value)
        },
        countdownEnabled: withFallback(() => store.permissions?.countdownEnabled, defaultSettings.permissions.countdownEnabled),
        setCountdownEnabled(value: boolean) {
          setStore("permissions", "countdownEnabled", value)
        },
        countdownDuration: withFallback(() => store.permissions?.countdownDuration, defaultSettings.permissions.countdownDuration),
        setCountdownDuration(value: number) {
          setStore("permissions", "countdownDuration", Math.max(1, Math.min(60, value)))
        },
      },
      notifications: {
        agent: withFallback(() => store.notifications?.agent, defaultSettings.notifications.agent),
        setAgent(value: boolean) {
          setStore("notifications", "agent", value)
        },
        permissions: withFallback(() => store.notifications?.permissions, defaultSettings.notifications.permissions),
        setPermissions(value: boolean) {
          setStore("notifications", "permissions", value)
        },
        errors: withFallback(() => store.notifications?.errors, defaultSettings.notifications.errors),
        setErrors(value: boolean) {
          setStore("notifications", "errors", value)
        },
        vulnerability: withFallback(() => store.notifications?.vulnerability, defaultSettings.notifications.vulnerability),
        setVulnerability(value: boolean) {
          setStore("notifications", "vulnerability", value)
        },
        vulnerabilityPopup: withFallback(
          () => store.notifications?.vulnerabilityPopup,
          defaultSettings.notifications.vulnerabilityPopup,
        ),
        setVulnerabilityPopup(value: boolean) {
          setStore("notifications", "vulnerabilityPopup", value)
        },
        vulnerabilityMinSeverity: withFallback(
          () => store.notifications?.vulnerabilityMinSeverity,
          defaultSettings.notifications.vulnerabilityMinSeverity,
        ),
        setVulnerabilityMinSeverity(value: "critical" | "high" | "medium" | "low" | "info") {
          setStore("notifications", "vulnerabilityMinSeverity", value)
        },
      },
      sounds: {
        agentEnabled: withFallback(() => store.sounds?.agentEnabled, defaultSettings.sounds.agentEnabled),
        setAgentEnabled(value: boolean) {
          setStore("sounds", "agentEnabled", value)
        },
        agent: withFallback(() => store.sounds?.agent, defaultSettings.sounds.agent),
        setAgent(value: string) {
          setStore("sounds", "agent", value)
        },
        permissionsEnabled: withFallback(
          () => store.sounds?.permissionsEnabled,
          defaultSettings.sounds.permissionsEnabled,
        ),
        setPermissionsEnabled(value: boolean) {
          setStore("sounds", "permissionsEnabled", value)
        },
        permissions: withFallback(() => store.sounds?.permissions, defaultSettings.sounds.permissions),
        setPermissions(value: string) {
          setStore("sounds", "permissions", value)
        },
        errorsEnabled: withFallback(() => store.sounds?.errorsEnabled, defaultSettings.sounds.errorsEnabled),
        setErrorsEnabled(value: boolean) {
          setStore("sounds", "errorsEnabled", value)
        },
        errors: withFallback(() => store.sounds?.errors, defaultSettings.sounds.errors),
        setErrors(value: string) {
          setStore("sounds", "errors", value)
        },
        vulnerabilityEnabled: withFallback(
          () => store.sounds?.vulnerabilityEnabled,
          defaultSettings.sounds.vulnerabilityEnabled,
        ),
        setVulnerabilityEnabled(value: boolean) {
          setStore("sounds", "vulnerabilityEnabled", value)
        },
        vulnerability: withFallback(() => store.sounds?.vulnerability, defaultSettings.sounds.vulnerability),
        setVulnerability(value: string) {
          setStore("sounds", "vulnerability", value)
        },
      },
    }
  },
})
