import { createEffect, createSignal, on } from "solid-js"
import { useParams } from "@solidjs/router"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { usePrompt } from "@/context/prompt"

/**
 * Session goal (/goal) state.
 *
 * The prompt-context "goal" item is the single source of truth: the /goal
 * command and the header actions mutate it, and every provider turn carries it
 * (build-request-parts renders it as a <goal> synthetic part). This hook adds
 * two things on top:
 *
 *  1. Persistence — the goal survives reloads and is scoped per session
 *     (desktop storage or localStorage, mirroring Persist.session keying).
 *  2. Restoration — when a session is opened, its stored goal is re-added to
 *     the prompt context; switching away removes the item so goals never leak
 *     across sessions.
 */
export function createSessionGoal() {
  const params = useParams()
  const platform = usePlatform()
  const prompt = usePrompt()
  const language = useLanguage()

  const [goal, setGoal] = createSignal<string | undefined>(undefined)
  const [loaded, setLoaded] = createSignal(false)
  // The session the goal state below belongs to. The restore/mirror effects are
  // guarded by it: on a session switch they run before the switch effect (they
  // are created earlier), and without this guard they would act on the new
  // session using the previous session's goal() value.
  const [activeId, setActiveId] = createSignal<string | undefined>(undefined)

  const storageKey = (sessionID: string) => `session:${sessionID}:goal.v1`

  const read = (sessionID: string): Promise<string | undefined> => {
    if (platform.platform === "desktop" && platform.storage) {
      const store = platform.storage()
      if (!store) return Promise.resolve(undefined)
      return Promise.resolve(store.getItem(storageKey(sessionID))).then((v) => v ?? undefined)
    }
    try {
      return Promise.resolve(localStorage.getItem(storageKey(sessionID)) ?? undefined)
    } catch {
      return Promise.resolve(undefined)
    }
  }

  const write = (sessionID: string, value: string | undefined) => {
    if (platform.platform === "desktop" && platform.storage) {
      const store = platform.storage()
      if (!store) return
      if (value === undefined) void store.removeItem(storageKey(sessionID))
      else void store.setItem(storageKey(sessionID), value)
      return
    }
    try {
      if (value === undefined) localStorage.removeItem(storageKey(sessionID))
      else localStorage.setItem(storageKey(sessionID), value)
    } catch {
      // storage unavailable (private mode etc.) — goal just won't persist
    }
  }

  const contextGoal = () => {
    const item = prompt.context.items().find((item) => item.type === "goal")
    return item?.type === "goal" ? item : undefined
  }

  const addContextGoal = (text: string) => {
    prompt.context.remove("goal:current")
    prompt.context.add({
      type: "goal",
      label: language.t("prompt.context.goalLabel", { text }),
      text,
    })
  }

  /** Public: remove the goal for the current session (header ×, completion). */
  const removeGoal = () => {
    prompt.context.remove("goal:current")
  }

  /** Public: replace the goal for the current session (header edit, /goal). */
  const setSessionGoal = (text: string) => {
    addContextGoal(text)
  }

  // Restore: stored goal -> prompt context (drives every-turn injection).
  // NOTE: declared BEFORE the mirror effect below. Solid runs effects in
  // creation order, so on a session switch the restore-add runs first and the
  // mirror sees a consistent context instead of mistaking "not restored yet"
  // for "user removed the goal" (which would wipe the stored goal).
  createEffect(() => {
    if (!loaded() || !prompt.ready()) return
    const id = params.id
    if (!id || id !== activeId()) return
    const text = goal()
    if (!text) return
    if (contextGoal()) return
    addContextGoal(text)
  })

  // Mirror prompt-context goal -> state + storage (single source of truth is
  // the context item, so the /goal command and header actions both work).
  createEffect(() => {
    if (!loaded() || !prompt.ready()) return
    const id = params.id
    if (!id || id !== activeId()) return
    const text = contextGoal()?.text
    const current = goal()
    if (text === current) return
    setGoal(text)
    write(id, text)
  })

  // On session switch: reset the goal state and restore this session's stored
  // goal. The prompt context is already scoped per session (Persist.scoped), so
  // there is nothing to drop here — removing "goal:current" at this point would
  // delete it from the newly opened session's own context (prompt.context has
  // already switched to the new session) and lose its goal.
  createEffect(
    on(
      () => params.id,
      () => {
        const id = params.id
        setActiveId(id)
        setGoal(undefined)
        setLoaded(false)
        if (!id) {
          setLoaded(true)
          return
        }
        void read(id).then((value) => {
          // Session may have changed again while reading.
          if (params.id !== id) return
          setGoal(value)
          setLoaded(true)
        })
      },
    ),
  )

  return { goal, setSessionGoal, removeGoal }
}
