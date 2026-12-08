// Floating desktop pet sprite shown in the bottom-right corner.
// Sprite assets and metadata are served by the hivehack server under /pet.
// Full management (add/switch/delete/size) lives in Settings → 桌面宠物.
// Speech bubble driven by pet-speech.tsx (event-based mood system).

import { Component, Show, createMemo, createResource, createSignal, onCleanup, onMount } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { useServer } from "@/context/server"
import { authHeaders } from "@/utils/server"
import { PetSpeechBubble, usePetSpeech, triggerPetSpeech } from "./pet-speech"
import {
  PET_SIZE_MIN,
  PET_SIZE_MAX,
  PET_SIZE_DEFAULT,
  loadPetState,
  savePetState,
  notifyPetRefresh,
  REFRESH_EVENT,
  STATE_EVENT,
  type LocalPetState,
} from "./pet-state"

// Re-export for consumers that previously imported from this file.
export { PET_SIZE_MIN, PET_SIZE_MAX, PET_SIZE_DEFAULT, loadPetState, savePetState, notifyPetRefresh } from "./pet-state"

type Pet = {
  id: string
  folder: string
  displayName: string
  description?: string
  kind?: string
  spritesheetPath?: string
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

export const DesktopPet: Component = () => {
  const server = useServer()
  const navigate = useNavigate()
  const [state, setState] = createSignal<LocalPetState>(loadPetState())
  const [dragging, setDragging] = createSignal(false)
  const [resizing, setResizing] = createSignal(false)
  const [moved, setMoved] = createSignal(false)
  let dragStart: { x: number; y: number; right: number; bottom: number } | null = null
  let resizeStart: { x: number; y: number; size: number } | null = null

  const speech = usePetSpeech()

  const apiBase = () => server.url

  const [pets, { refetch }] = createResource<Pet[]>(async () => {
    if (!apiBase()) return []
    const r = await fetch(`${apiBase()}/pet`, { headers: authHeaders(server) }).catch(() => null)
    if (!r?.ok) return []
    return r.json() as Promise<Pet[]>
  })

  createMemo(() => {
    const list = pets()
    if (!list || list.length === 0) return
    const sel = state().selectedFolder
    if (!sel || !list.find((p) => p.folder === sel)) {
      setState(savePetState({ selectedFolder: list[0].folder }))
    }
  })

  const currentPet = createMemo(() => {
    const list = pets()
    if (!list) return null
    return list.find((p) => p.folder === state().selectedFolder) ?? list[0] ?? null
  })

  const spriteUrl = createMemo(() => {
    const p = currentPet()
    if (!p || !apiBase()) return ""
    return `${apiBase()}/pet/${encodeURIComponent(p.folder)}/sprite`
  })

  const size = () => clamp(state().size, PET_SIZE_MIN, PET_SIZE_MAX)

  const anchorStyle = createMemo<Record<string, string>>(() => {
    const s = size()
    const a = state().anchor
    if (!a) return { right: "24px", bottom: "24px" }
    const w = window.innerWidth
    const h = window.innerHeight
    const right = clamp(a.right, 0, Math.max(0, w - s))
    const bottom = clamp(a.bottom, 0, Math.max(0, h - s))
    return { right: `${right}px`, bottom: `${bottom}px` }
  })

  const onDragStart = (e: MouseEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    setMoved(false)
    setDragging(true)
    const cur = state().anchor ?? { right: 24, bottom: 24 }
    dragStart = { x: e.clientX, y: e.clientY, right: cur.right, bottom: cur.bottom }
  }

  const onDragMove = (e: MouseEvent) => {
    if (resizing() && resizeStart) {
      const delta = Math.max(e.clientX - resizeStart.x, resizeStart.y - e.clientY)
      const next = clamp(resizeStart.size + delta, PET_SIZE_MIN, PET_SIZE_MAX)
      setState((s) => ({ ...s, size: next }))
      return
    }
    if (!dragging() || !dragStart) return
    const dx = e.clientX - dragStart.x
    const dy = e.clientY - dragStart.y
    if (Math.hypot(dx, dy) > 4) setMoved(true)
    const s = size()
    const w = window.innerWidth
    const h = window.innerHeight
    const right = clamp(dragStart.right - dx, 0, Math.max(0, w - s))
    const bottom = clamp(dragStart.bottom - dy, 0, Math.max(0, h - s))
    setState((p) => ({ ...p, anchor: { right, bottom } }))
  }

  const onDragEnd = () => {
    if (resizing()) {
      setResizing(false)
      resizeStart = null
      savePetState({ size: state().size })
      return
    }
    if (!dragging()) return
    setDragging(false)
    if (state().anchor) savePetState({ anchor: state().anchor })
    dragStart = null
  }

  const onResizeStart = (e: MouseEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    setResizing(true)
    resizeStart = { x: e.clientX, y: e.clientY, size: size() }
  }

  const onClick = (e: MouseEvent) => {
    if (moved()) return
    e.preventDefault()
    triggerPetSpeech("idle")
  }

  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    const next = clamp(size() + (e.deltaY < 0 ? 8 : -8), PET_SIZE_MIN, PET_SIZE_MAX)
    setState(savePetState({ size: next }))
  }

  const onRefresh = () => void refetch()
  const onStateEvent = () => setState(loadPetState())
  const onResizeWindow = () => setState((s) => ({ ...s }))

  onMount(() => {
    window.addEventListener("mousemove", onDragMove)
    window.addEventListener("mouseup", onDragEnd)
    window.addEventListener(REFRESH_EVENT, onRefresh)
    window.addEventListener(STATE_EVENT, onStateEvent)
    window.addEventListener("resize", onResizeWindow)
  })
  onCleanup(() => {
    window.removeEventListener("mousemove", onDragMove)
    window.removeEventListener("mouseup", onDragEnd)
    window.removeEventListener(REFRESH_EVENT, onRefresh)
    window.removeEventListener(STATE_EVENT, onStateEvent)
    window.removeEventListener("resize", onResizeWindow)
  })

  return (
    <Show when={!state().hidden && currentPet()}>
      <div
        class="fixed z-40 select-none group"
        classList={{
          "cursor-grabbing": dragging(),
          "cursor-grab": !dragging() && !resizing(),
          "cursor-nwse-resize": resizing(),
        }}
        style={{
          ...anchorStyle(),
          width: `${size()}px`,
          height: `${size()}px`,
          "user-select": "none",
          "-webkit-user-drag": "none",
        }}
        onMouseDown={onDragStart}
        onClick={onClick}
        onContextMenu={(e) => {
          e.preventDefault()
          navigate("/settings#pets")
        }}
        onWheel={onWheel}
        title={`${currentPet()?.displayName ?? ""} · 点击说话 · 拖动移动 · 右键打开设置`}
      >
        {/* Speech bubble */}
        <PetSpeechBubble text={speech} />

        <img
          src={spriteUrl()}
          alt={currentPet()?.displayName}
          class="w-full h-full object-contain drop-shadow-lg transition-opacity"
          classList={{
            "opacity-90": dragging() || resizing(),
            "animate-pet-bob": !dragging() && !resizing(),
          }}
          style={{
            "image-rendering": "pixelated",
            "pointer-events": "none",
          }}
          draggable={false}
        />

        {/* Resize handle */}
        <div
          class="absolute -top-1 -right-1 size-4 rounded-full bg-surface-interactive-base text-text-on-interactive-base shadow flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-nwse-resize"
          style={{ "pointer-events": "auto" }}
          onMouseDown={onResizeStart}
          onClick={(e) => e.stopPropagation()}
          title="拖动调整大小"
        >
          <svg viewBox="0 0 16 16" class="size-2.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M2 14 L14 2" />
            <path d="M6 14 L14 6" />
          </svg>
        </div>

        <style>{`
          @keyframes pet-bob {
            0%, 100% { transform: translateY(0); }
            50% { transform: translateY(-6px); }
          }
          .animate-pet-bob { animation: pet-bob 2.5s ease-in-out infinite; }
        `}</style>
      </div>
    </Show>
  )
}
