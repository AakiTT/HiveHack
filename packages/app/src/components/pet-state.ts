// Shared pet state utilities used by desktop-pet.tsx, settings-pet.tsx, and pet-speech.tsx.
// Extracted to avoid circular imports.

export const PET_SIZE_MIN = 48
export const PET_SIZE_MAX = 320
export const PET_SIZE_DEFAULT = 96

export type LocalPetState = {
  selectedFolder: string | null
  anchor: { right: number; bottom: number } | null
  size: number
  hidden: boolean
}

const STORAGE_KEY = "hivehack.desktop-pet.v2"
const REFRESH_EVENT = "hivehack:pet-refresh"
const STATE_EVENT = "hivehack:pet-state"

function defaultState(): LocalPetState {
  return { selectedFolder: null, anchor: null, size: PET_SIZE_DEFAULT, hidden: false }
}

export function loadPetState(): LocalPetState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) return { ...defaultState(), ...(JSON.parse(raw) as Partial<LocalPetState>) }
    const legacy = localStorage.getItem("hivehack.desktop-pet.v1")
    if (legacy) {
      const v1 = JSON.parse(legacy) as { selectedFolder?: string | null; hidden?: boolean }
      return { ...defaultState(), selectedFolder: v1.selectedFolder ?? null, hidden: !!v1.hidden }
    }
  } catch {}
  return defaultState()
}

export function savePetState(patch: Partial<LocalPetState>): LocalPetState {
  const next = { ...loadPetState(), ...patch }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {}
  window.dispatchEvent(new CustomEvent(STATE_EVENT))
  return next
}

export function notifyPetRefresh() {
  window.dispatchEvent(new CustomEvent(REFRESH_EVENT))
}

export { REFRESH_EVENT, STATE_EVENT }
