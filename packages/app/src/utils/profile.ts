import { createSignal, type Accessor } from "solid-js"

export const DEFAULT_OPERATOR = "HiveHacker"
export const MAX_OPERATOR_LEN = 24

const STORAGE_KEY = "hivehack.home.profile.operator"

// Plain-localStorage backed singleton. Avoids `persisted()` because that
// helper synchronously calls `usePlatform()` and would crash if anything
// touches the store at module-evaluation time (before PlatformProvider is
// mounted). Operator name is a simple string and doesn't need the desktop
// secure-storage abstraction.
function readInitial(): string {
  if (typeof localStorage === "undefined") return DEFAULT_OPERATOR
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULT_OPERATOR
    const trimmed = raw.trim()
    return trimmed.length === 0 ? DEFAULT_OPERATOR : trimmed.slice(0, MAX_OPERATOR_LEN)
  } catch {
    return DEFAULT_OPERATOR
  }
}

function writeBack(value: string) {
  if (typeof localStorage === "undefined") return
  try {
    localStorage.setItem(STORAGE_KEY, value)
  } catch {
    // Ignore quota / privacy-mode errors — the in-memory signal still works.
  }
}

const [operator, setOperatorSignal] = createSignal(readInitial())

// Cross-tab sync: pick up edits made in another window/tab.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY) return
    const next = (event.newValue ?? "").trim().slice(0, MAX_OPERATOR_LEN) || DEFAULT_OPERATOR
    if (next !== operator()) setOperatorSignal(next)
  })
}

export type ProfileHook = {
  operator: Accessor<string>
  setOperator: (next: string) => void
}

export function useProfile(): ProfileHook {
  return {
    operator,
    setOperator(next: string) {
      const trimmed = (next ?? "").trim().slice(0, MAX_OPERATOR_LEN) || DEFAULT_OPERATOR
      setOperatorSignal(trimmed)
      writeBack(trimmed)
    },
  }
}
