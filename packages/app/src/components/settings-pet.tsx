// Settings panel for managing the floating desktop pet:
// - List, switch, delete bundled and user-uploaded pets
// - Adjust display size
// - Show / hide and reset position
// - Upload custom sprites (webp / gif / png / apng / svg ...)

import { Component, For, Show, createMemo, createResource, createSignal } from "solid-js"
import { Icon } from "@hivehack-io/ui/icon"
import { showToast } from "@hivehack-io/ui/toast"
import { useServer } from "@/context/server"
import { authHeaders } from "@/utils/server"
import {
  PET_SIZE_DEFAULT,
  PET_SIZE_MAX,
  PET_SIZE_MIN,
  loadPetState,
  notifyPetRefresh,
  savePetState,
} from "./pet-state"

type Pet = {
  id: string
  folder: string
  displayName: string
  description?: string
  kind?: string
  spritesheetPath?: string
}

const ACCEPT_TYPES = "image/webp,image/gif,image/png,image/apng,image/jpeg,image/svg+xml,image/avif"

export const SettingsPet: Component = () => {
  const server = useServer()
  const apiBase = () => server.url

  const [pets, { refetch }] = createResource<Pet[]>(async () => {
    if (!apiBase()) return []
    const r = await fetch(`${apiBase()}/pet`, { headers: authHeaders(server) }).catch(() => null)
    if (!r?.ok) return []
    return r.json() as Promise<Pet[]>
  })

  const [localState, setLocalState] = createSignal(loadPetState())
  const [showUpload, setShowUpload] = createSignal(false)
  const [busy, setBusy] = createSignal<string | null>(null)

  const selected = () => localState().selectedFolder
  const hidden = () => localState().hidden
  const size = () => localState().size

  const reload = async () => {
    await refetch()
    notifyPetRefresh()
  }

  const select = (folder: string) => {
    setLocalState(savePetState({ selectedFolder: folder }))
    notifyPetRefresh()
  }

  const toggleHidden = () => {
    setLocalState(savePetState({ hidden: !hidden() }))
    notifyPetRefresh()
  }

  const resetPosition = () => {
    setLocalState(savePetState({ anchor: null }))
    notifyPetRefresh()
  }

  const setSize = (v: number) => {
    setLocalState(savePetState({ size: Math.max(PET_SIZE_MIN, Math.min(PET_SIZE_MAX, v)) }))
    notifyPetRefresh()
  }

  const resetSize = () => setSize(PET_SIZE_DEFAULT)

  const deletePet = async (folder: string) => {
    if (!confirm(`确定要删除该宠物吗？此操作不可撤销。`)) return
    setBusy(folder)
    const r = await fetch(`${apiBase()}/pet/${encodeURIComponent(folder)}`, {
      method: "DELETE",
      headers: authHeaders(server),
    }).catch(() => null)
    setBusy(null)
    if (!r?.ok) {
      showToast({ variant: "error", title: "删除失败" })
      return
    }
    if (selected() === folder) {
      setLocalState(savePetState({ selectedFolder: null }))
    }
    showToast({ variant: "success", title: "已删除" })
    await reload()
  }

  return (
    <div class="flex flex-col h-full overflow-y-auto no-scrollbar px-4 pb-10 sm:px-10 sm:pb-10">
      <div class="sticky top-0 z-10 bg-[linear-gradient(to_bottom,var(--surface-raised-stronger-non-alpha)_calc(100%_-_24px),transparent)]">
        <div class="flex flex-col gap-1 pt-6 pb-8">
          <h2 class="text-16-medium text-text-strong">桌面宠物</h2>
          <p class="text-12-regular text-text-weak">
            管理首页右下角的电子精灵：切换、添加 GIF / WebP / PNG 贴图、调整大小或暂时隐藏。
            <a
              href="https://codex-pets.net/"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex items-center gap-1 ml-1 text-text-interactive-base hover:underline"
            >
              获取更多宠物 →
            </a>
          </p>
        </div>
      </div>

      <div class="flex flex-col gap-6 w-full">
        {/* Display preferences */}
        <div class="flex flex-col gap-1">
          <h3 class="text-14-medium text-text-strong pb-2">显示</h3>
          <div class="bg-surface-raised-base px-4 rounded-lg">
            <div class="flex items-center justify-between gap-4 py-3 border-b border-border-weak-base">
              <div class="flex flex-col gap-0.5 min-w-0">
                <span class="text-14-medium text-text-strong">在首页显示宠物</span>
                <span class="text-12-regular text-text-weak">关闭后，宠物将不再出现在首页右下角。</span>
              </div>
              <button
                type="button"
                onClick={toggleHidden}
                class="px-3 py-1.5 text-12-medium rounded cursor-pointer transition-colors"
                classList={{
                  "bg-surface-interactive-base text-text-on-interactive-base hover:bg-surface-interactive-hover": !hidden(),
                  "bg-surface-raised-stronger text-text-base hover:bg-surface-base-hover": hidden(),
                }}
              >
                {hidden() ? "已隐藏" : "显示中"}
              </button>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-4 py-3 border-b border-border-weak-base">
              <div class="flex flex-col gap-0.5 min-w-0">
                <span class="text-14-medium text-text-strong">尺寸</span>
                <span class="text-12-regular text-text-weak">
                  支持 {PET_SIZE_MIN}–{PET_SIZE_MAX}px。也可在首页悬停宠物 <kbd class="px-1 py-0.5 rounded bg-surface-inset-base text-11-regular">Ctrl + 滚轮</kbd> 缩放，或拖动右上角小圆点。
                </span>
              </div>
              <div class="flex items-center gap-3 min-w-[260px]">
                <input
                  type="range"
                  min={PET_SIZE_MIN}
                  max={PET_SIZE_MAX}
                  step={2}
                  value={size()}
                  onInput={(e) => setSize(parseInt(e.currentTarget.value))}
                  class="flex-1 accent-icon-interactive-base"
                />
                <input
                  type="number"
                  min={PET_SIZE_MIN}
                  max={PET_SIZE_MAX}
                  value={size()}
                  onChange={(e) => {
                    const v = parseInt(e.currentTarget.value)
                    if (!isNaN(v)) setSize(v)
                  }}
                  class="w-16 px-2 py-1 text-13-regular text-center bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong tabular-nums"
                />
                <span class="text-12-regular text-text-weak">px</span>
                <button
                  type="button"
                  onClick={resetSize}
                  class="px-2 py-1 text-12-regular text-text-base hover:bg-surface-base-hover rounded cursor-pointer"
                  title={`恢复默认 ${PET_SIZE_DEFAULT}px`}
                >
                  恢复
                </button>
              </div>
            </div>

            <div class="flex items-center justify-between gap-4 py-3">
              <div class="flex flex-col gap-0.5 min-w-0">
                <span class="text-14-medium text-text-strong">恢复默认位置</span>
                <span class="text-12-regular text-text-weak">将宠物移回首页右下角。</span>
              </div>
              <button
                type="button"
                onClick={resetPosition}
                class="px-3 py-1.5 text-12-medium text-text-base hover:bg-surface-base-hover rounded cursor-pointer"
              >
                恢复
              </button>
            </div>
          </div>
        </div>

        {/* Pet roster */}
        <div class="flex flex-col gap-1">
          <div class="flex items-center justify-between pb-2">
            <h3 class="text-14-medium text-text-strong">宠物列表</h3>
            <button
              type="button"
              onClick={() => setShowUpload(true)}
              class="flex items-center gap-1.5 px-3 py-1.5 text-12-medium bg-surface-interactive-base text-text-on-interactive-base hover:bg-surface-interactive-hover rounded cursor-pointer transition-colors"
            >
              <Icon name="plus-small" size="small" />
              <span>添加新宠物</span>
            </button>
          </div>
          <div class="bg-surface-raised-base rounded-lg overflow-hidden">
            <Show
              when={pets() && pets()!.length > 0}
              fallback={
                <div class="flex flex-col items-center justify-center gap-2 py-10 text-text-weaker">
                  <Icon name="photo" size="large" />
                  <span class="text-13-regular">暂无宠物，点击右上方添加。</span>
                </div>
              }
            >
              <ul class="flex flex-col">
                <For each={pets()}>
                  {(p) => (
                    <li
                      class="flex items-center gap-3 px-4 py-3 border-b border-border-weak-base last:border-b-0 transition-colors hover:bg-surface-base-hover cursor-pointer"
                      classList={{ "bg-surface-base-hover": p.folder === selected() }}
                      onClick={() => select(p.folder)}
                    >
                      <div
                        class="size-12 shrink-0 rounded bg-surface-inset-base overflow-hidden flex items-center justify-center"
                        style={{ "image-rendering": "pixelated" }}
                      >
                        <img
                          src={`${apiBase()}/pet/${encodeURIComponent(p.folder)}/sprite`}
                          alt={p.displayName}
                          class="w-full h-full object-contain"
                          style={{ "image-rendering": "pixelated" }}
                          draggable={false}
                        />
                      </div>
                      <div class="flex flex-col gap-0.5 flex-1 min-w-0">
                        <div class="flex items-center gap-2">
                          <span class="text-13-medium text-text-strong truncate">{p.displayName}</span>
                          <Show when={p.folder === selected()}>
                            <span class="text-10-medium text-icon-success-base px-1.5 py-0.5 rounded bg-surface-success-base/30">
                              使用中
                            </span>
                          </Show>
                          <Show when={p.spritesheetPath}>
                            <span class="text-10-regular text-text-weaker font-mono uppercase">
                              {(p.spritesheetPath ?? "").replace(/^.*\./, "")}
                            </span>
                          </Show>
                        </div>
                        <Show when={p.description}>
                          <span class="text-11-regular text-text-weak truncate">{p.description}</span>
                        </Show>
                        <span class="text-10-regular text-text-weaker font-mono truncate">{p.folder}</span>
                      </div>
                      <button
                        type="button"
                        class="shrink-0 p-2 text-text-weaker hover:text-icon-critical-base hover:bg-surface-critical-base/30 rounded cursor-pointer transition-colors disabled:opacity-50"
                        disabled={busy() === p.folder}
                        onClick={(e) => {
                          e.stopPropagation()
                          void deletePet(p.folder)
                        }}
                        title="删除"
                      >
                        <Icon name="trash" size="small" />
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </div>
        </div>
      </div>

      <Show when={showUpload()}>
        <UploadDialog
          onClose={() => setShowUpload(false)}
          onUploaded={async () => {
            setShowUpload(false)
            await reload()
          }}
        />
      </Show>
    </div>
  )
}

const UploadDialog: Component<{
  onClose: () => void
  onUploaded: () => void | Promise<void>
}> = (props) => {
  const server = useServer()
  const [id, setId] = createSignal("")
  const [displayName, setDisplayName] = createSignal("")
  const [description, setDescription] = createSignal("")
  const [kind, setKind] = createSignal("creature")
  const [file, setFile] = createSignal<File | null>(null)
  const [preview, setPreview] = createSignal<string | null>(null)
  const [submitting, setSubmitting] = createSignal(false)
  const [dragOver, setDragOver] = createSignal(false)

  const setSpritesheet = (f: File | null) => {
    setFile(f)
    const prev = preview()
    if (prev) URL.revokeObjectURL(prev)
    setPreview(f ? URL.createObjectURL(f) : null)
    // Auto-fill ID from the filename if the user hasn't typed anything yet.
    if (f && !id()) {
      const stem = f.name.replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9-_]/g, "-")
      if (stem) setId(stem)
    }
    if (f && !displayName()) {
      setDisplayName(f.name.replace(/\.[^.]+$/, ""))
    }
  }

  const onFileChange = (e: Event) => {
    setSpritesheet((e.currentTarget as HTMLInputElement).files?.[0] ?? null)
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragOver(false)
    const f = e.dataTransfer?.files?.[0]
    if (!f) return
    if (!f.type.startsWith("image/")) {
      showToast({ variant: "error", title: "请选择图片文件" })
      return
    }
    setSpritesheet(f)
  }

  const submit = async (e: SubmitEvent) => {
    e.preventDefault()
    if (!id() || !displayName() || !file()) {
      showToast({ variant: "error", title: "请填写完整信息" })
      return
    }
    setSubmitting(true)
    const form = new FormData()
    form.set("id", id())
    form.set("displayName", displayName())
    form.set("description", description())
    form.set("kind", kind())
    form.set("spritesheet", file()!)
    const r = await fetch(`${server.url}/pet/upload`, {
      method: "POST",
      headers: authHeaders(server),
      body: form,
    }).catch(() => null)
    setSubmitting(false)
    if (!r?.ok) {
      const txt = await r?.text().catch(() => "") ?? ""
      showToast({ variant: "error", title: "上传失败", description: txt || "请检查文件与字段。" })
      return
    }
    showToast({ variant: "success", title: "添加成功" })
    await props.onUploaded()
  }

  return (
    <div
      class="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
      onClick={props.onClose}
    >
      <form
        class="bg-surface-raised-stronger border border-border-base rounded-lg shadow-xl p-6 w-full max-w-lg flex flex-col gap-4"
        onClick={(e) => e.stopPropagation()}
        onSubmit={submit}
      >
        <div class="flex items-center justify-between">
          <h3 class="text-14-medium text-text-strong">添加桌面宠物</h3>
          <button
            type="button"
            class="text-text-weaker hover:text-text-base cursor-pointer p-1 rounded"
            onClick={props.onClose}
          >
            <Icon name="close-small" size="normal" />
          </button>
        </div>

        <div class="flex gap-4">
          <div class="size-24 shrink-0 rounded bg-surface-inset-base flex items-center justify-center overflow-hidden border border-border-weak-base">
            <Show
              when={preview()}
              fallback={<Icon name="photo" size="large" class="text-text-weaker" />}
            >
              <img
                src={preview()!}
                alt="预览"
                class="w-full h-full object-contain"
                style={{ "image-rendering": "pixelated" }}
              />
            </Show>
          </div>
          <label
            class="flex-1 flex flex-col gap-1.5 items-center justify-center bg-surface-raised-base hover:bg-surface-base-hover transition-colors border border-dashed rounded cursor-pointer p-4 text-center"
            classList={{
              "border-border-strong bg-surface-base-hover": dragOver(),
              "border-border-base": !dragOver(),
            }}
            onDragOver={(e) => {
              e.preventDefault()
              setDragOver(true)
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
          >
            <Icon name="cloud-upload" size="medium" class="text-text-weak" />
            <span class="text-12-medium text-text-base">{file() ? file()!.name : "选择或拖入精灵贴图"}</span>
            <span class="text-11-regular text-text-weaker">支持 GIF（推荐用于动画）、WebP、APNG、PNG、JPG、SVG</span>
            <input
              type="file"
              accept={ACCEPT_TYPES}
              onChange={onFileChange}
              class="hidden"
            />
          </label>
        </div>

        <div class="grid grid-cols-2 gap-3">
          <div class="flex flex-col gap-1">
            <label class="text-11-regular text-text-weaker">ID（英文/数字/连字符）</label>
            <input
              type="text"
              value={id()}
              onInput={(e) => setId(e.currentTarget.value.replace(/[^a-zA-Z0-9-_]/g, ""))}
              class="px-3 py-1.5 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong"
              placeholder="my-pet"
            />
          </div>
          <div class="flex flex-col gap-1">
            <label class="text-11-regular text-text-weaker">类别</label>
            <select
              value={kind()}
              onChange={(e) => setKind(e.currentTarget.value)}
              class="px-3 py-1.5 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong"
            >
              <option value="creature">creature</option>
              <option value="animal">animal</option>
              <option value="character">character</option>
              <option value="object">object</option>
            </select>
          </div>
        </div>

        <div class="flex flex-col gap-1">
          <label class="text-11-regular text-text-weaker">显示名称</label>
          <input
            type="text"
            value={displayName()}
            onInput={(e) => setDisplayName(e.currentTarget.value)}
            class="px-3 py-1.5 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong"
            placeholder="我的宠物"
          />
        </div>

        <div class="flex flex-col gap-1">
          <label class="text-11-regular text-text-weaker">描述（可选）</label>
          <textarea
            value={description()}
            onInput={(e) => setDescription(e.currentTarget.value)}
            class="px-3 py-1.5 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong min-h-[60px] resize-y"
            placeholder="一段简短的描述"
          />
        </div>

        <div class="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            class="px-3 py-1.5 text-12-regular text-text-base hover:bg-surface-base-hover rounded cursor-pointer"
            onClick={props.onClose}
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting()}
            class="px-4 py-1.5 text-12-medium text-text-on-interactive-base bg-surface-interactive-base hover:bg-surface-interactive-hover rounded cursor-pointer disabled:opacity-50 transition-colors"
          >
            {submitting() ? "上传中…" : "添加"}
          </button>
        </div>
      </form>
    </div>
  )
}
