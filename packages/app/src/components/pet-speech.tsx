// Pet speech bubble system.
// Listens to SDK events (vulnerability found, session idle/error, permission
// asked, compaction, etc.) and triggers mood-based phrases from the pet's
// dialogue.json. Renders a floating speech bubble next to the pet sprite.
//
// Usage: <PetSpeechBubble /> — place as a sibling of the pet sprite container.

import { createEffect, createMemo, createResource, createSignal, on, onCleanup, type Accessor, type Component } from "solid-js"
import { useGlobalSDK } from "@/context/global-sdk"
import { useServer } from "@/context/server"
import { authHeaders } from "@/utils/server"
import { loadPetState } from "./pet-state"

// Mood types matching the backend dialogue keys.
export type Mood =
  | "idle"
  | "greet"
  | "thinking"
  | "vuln_found"
  | "vuln_critical"
  | "vuln_high"
  | "task_done"
  | "error"
  | "permission"
  | "compact"

type Dialogue = Partial<Record<Mood, string[]>>

const SPEECH_DURATION_MS = 5000
const IDLE_INTERVAL_MS = 45000

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]
}

// Custom event for triggering speech from outside (e.g. session page).
const SPEECH_EVENT = "hivehack:pet-speech"
export function triggerPetSpeech(mood: Mood) {
  window.dispatchEvent(new CustomEvent(SPEECH_EVENT, { detail: mood }))
}

/**
 * Hook that drives the pet speech system. Returns the current speech text
 * (or null when silent). Listens to SDK events and maps them to moods.
 */
export function usePetSpeech(): Accessor<string | null> {
  const server = useServer()
  const sdk = useGlobalSDK()
  const [speech, setSpeech] = createSignal<string | null>(null)
  let hideTimer: ReturnType<typeof setTimeout> | undefined
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let lastVulnCount = -1

  const petFolder = createMemo(() => loadPetState().selectedFolder)

  const [dialogue] = createResource(
    () => ({ folder: petFolder(), url: server.url }),
    async ({ folder, url }) => {
      if (!folder || !url) return null
      const r = await fetch(`${url}/pet/${encodeURIComponent(folder)}/dialogue`, {
        headers: authHeaders(server),
      }).catch(() => null)
      if (!r?.ok) return null
      return r.json() as Promise<Dialogue>
    },
  )

  const say = (mood: Mood) => {
    const d = dialogue()
    if (!d) return
    const phrases = d[mood]
    if (!phrases || phrases.length === 0) return
    setSpeech(pick(phrases))
    if (hideTimer) clearTimeout(hideTimer)
    hideTimer = setTimeout(() => setSpeech(null), SPEECH_DURATION_MS)
  }

  // Greet on first load.
  createEffect(
    on(
      () => dialogue(),
      (d) => {
        if (d) say("greet")
      },
      { defer: true },
    ),
  )

  // Idle timer — say something random every ~45s when nothing else is happening.
  const resetIdle = () => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      say("idle")
      resetIdle()
    }, IDLE_INTERVAL_MS + Math.random() * 15000)
  }
  resetIdle()

  // Listen to SDK events.
  const unsub = sdk.event.listen((e) => {
    const ev = e.details
    if (!ev || typeof ev !== "object") return
    const type = (ev as { type?: string }).type
    const props = (ev as { properties?: Record<string, unknown> }).properties ?? {}

    switch (type) {
      case "vulnerability.updated": {
        const vulns = (props.vulnerabilities ?? []) as Array<{ severity?: string }>
        const count = vulns.length
        if (lastVulnCount >= 0 && count > lastVulnCount) {
          // New vuln(s) added — pick mood by highest new severity.
          const newest = vulns[vulns.length - 1]
          const sev = newest?.severity
          if (sev === "critical") say("vuln_critical")
          else if (sev === "high") say("vuln_high")
          else say("vuln_found")
        }
        lastVulnCount = count
        resetIdle()
        break
      }
      case "session.idle":
        say("task_done")
        resetIdle()
        break
      case "session.error":
        say("error")
        resetIdle()
        break
      case "permission.asked":
        say("permission")
        resetIdle()
        break
      case "session.compacted":
        say("compact")
        resetIdle()
        break
      case "session.status": {
        const status = props.status as { type?: string } | undefined
        if (status?.type === "busy") {
          say("thinking")
          resetIdle()
        }
        break
      }
    }
  })

  // External trigger (from session page or other components).
  const onExternal = (e: Event) => {
    const mood = (e as CustomEvent).detail as Mood
    if (mood) say(mood)
  }
  window.addEventListener(SPEECH_EVENT, onExternal)

  onCleanup(() => {
    unsub()
    window.removeEventListener(SPEECH_EVENT, onExternal)
    if (hideTimer) clearTimeout(hideTimer)
    if (idleTimer) clearTimeout(idleTimer)
  })

  return speech
}

/**
 * Renders the speech bubble. Position is absolute, meant to be placed inside
 * the same fixed container as the pet sprite.
 */
export const PetSpeechBubble: Component<{ text: Accessor<string | null> }> = (props) => {
  return (
    <div
      class="absolute left-1/2 -translate-x-1/2 transition-all duration-300 pointer-events-none"
      classList={{
        "opacity-100 -top-2 -translate-y-full": !!props.text(),
        "opacity-0 top-0 -translate-y-full": !props.text(),
      }}
      style={{ "max-width": "300px", "min-width": "100px" }}
    >
      <div class="relative bg-surface-raised-stronger/95 backdrop-blur-sm border border-border-base rounded-lg px-3.5 py-2.5 shadow-lg">
        <span class="text-13-regular text-text-strong leading-relaxed break-words">{props.text()}</span>
        {/* Tail triangle */}
        <div
          class="absolute left-1/2 -translate-x-1/2 -bottom-1.5 w-3 h-3 rotate-45 bg-surface-raised-stronger/95 border-r border-b border-border-base"
        />
      </div>
    </div>
  )
}
