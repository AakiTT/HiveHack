import { createStore } from "solid-js/store"
import { Persist, persisted, type PersistedWithReady } from "./persist"

// Singleton persisted store for vulnerability marks. The page renders multiple
// lists (desktop table + mobile cards) and may be remounted by the router;
// sharing one store avoids competing persisted instances with the same key.
let markedStore: PersistedWithReady<Record<string, boolean>> | undefined

export function useMarked() {
  if (!markedStore) {
    markedStore = persisted(
      Persist.global("vulnerabilities.marked.v1"),
      createStore<Record<string, boolean>>({}),
    )
  }
  return markedStore
}

export function vulnMarkKey(sessionID: string, vuln: { id?: string; title?: string; file?: string }) {
  return `${sessionID}|${vuln.id ?? `t:${vuln.title ?? ""}|f:${vuln.file ?? ""}`}`
}
