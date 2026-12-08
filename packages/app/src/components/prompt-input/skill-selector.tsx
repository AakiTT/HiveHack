import {
  Component,
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  on,
} from "solid-js"
import { createStore } from "solid-js/store"
import { Dialog } from "@hivehack-io/ui/dialog"
import { Checkbox } from "@hivehack-io/ui/checkbox"
import { Button } from "@hivehack-io/ui/button"
import { IconButton } from "@hivehack-io/ui/icon-button"
import { Icon } from "@hivehack-io/ui/icon"
import { Spinner } from "@hivehack-io/ui/spinner"
import { Markdown } from "@hivehack-io/ui/markdown"
import { useFilteredList } from "@hivehack-io/ui/hooks"
import { useGlobalSDK } from "@/context/global-sdk"

type Skill = {
  name: string
  description: string
  category?: string
  source?: "builtin" | "external"
}

type SkillSelectorProps = {
  selected: string[]
  onChange: (names: string[]) => void
  onClose: () => void
  label?: string
  emptyLabel?: string
  searchPlaceholder?: string
  previewLabel?: string
  previewHint?: string
  loadMoreLabel?: (remain: number) => string
  clearLabel?: string
  selectedCountLabel?: (count: number) => string
  totalCountLabel?: (count: number) => string
}

const PAGE_SIZE = 50
let skillCache: Skill[] | null = null

export const SkillSelector: Component<SkillSelectorProps> = (props) => {
  const sdk = useGlobalSDK()
  const [preview, setPreview] = createSignal<string | null>(null)
  const [previewStore, setPreviewStore] = createStore<Record<string, { content: string; loading: boolean }>>({})
  const [shown, setShown] = createSignal(PAGE_SIZE)
  const [skills, setSkills] = createSignal<Skill[]>([])
  const [loading, setLoading] = createSignal(false)

  createEffect(
    on(
      () => skills(),
      () => setShown(PAGE_SIZE),
    ),
  )

  const {
    flat,
    setActive,
    onInput,
    filter,
    refetch,
  } = useFilteredList<Skill>({
    items: () => skills(),
    key: (x) => x?.name ?? "",
    filterKeys: ["name", "description", "category"],
    onSelect: (skill) => {
      if (!skill) return
      toggle(skill.name)
    },
  })

  const loadSkills = async () => {
    if (skillCache) {
      setSkills(skillCache)
      return
    }
    if (loading()) return
    setLoading(true)
    try {
      const res = await sdk.client.skill.search({ source: "external" })
      skillCache = (res.data ?? []) as Skill[]
      setSkills(skillCache)
    } finally {
      setLoading(false)
    }
  }

  loadSkills()

  createEffect(
    on(
      () => filter(),
      () => setShown(PAGE_SIZE),
    ),
  )

  const selectedSet = createMemo(() => new Set(props.selected))

  const pagedSkills = createMemo(() => flat().slice(0, shown()))
  const hasMore = createMemo(() => flat().length > shown())

  const toggle = (name: string) => {
    const next = new Set(props.selected)
    if (next.has(name)) next.delete(name)
    else next.add(name)
    props.onChange(Array.from(next))
  }

  const togglePreview = (name: string) => {
    if (preview() === name) {
      setPreview(null)
      return
    }
    setPreview(name)
    if (previewStore[name]) return
    setPreviewStore(name, { content: "", loading: true })
    sdk.client.skill
      .get({ name })
      .then((res) => {
        const content = (res.data as { content?: string } | undefined)?.content ?? ""
        setPreviewStore(name, { content, loading: false })
      })
      .catch(() => {
        setPreviewStore(name, { content: "", loading: false })
      })
  }

  const refresh = async () => {
    skillCache = null
    await loadSkills()
  }

  return (
    <Dialog class="skill-selector-dialog p-0 overflow-hidden">
      <div class="flex flex-row w-full h-full min-h-0">
        <div class="w-[360px] flex flex-col border-r border-border-weak-base">
          <div class="flex items-center justify-between px-3 py-2 border-b border-border-weak-base">
            <span class="text-13-medium text-text-strong">{props.label ?? "选择技能"}</span>
            <div class="flex items-center gap-1">
              <IconButton
                type="button"
                icon="refresh"
                variant="ghost"
                class="size-6 text-text-weak hover:text-text-strong"
                onClick={refresh}
                aria-label="Refresh skills"
              />
              <Show when={props.selected.length > 0}>
                <Button variant="ghost" size="small" onClick={() => props.onChange([])}>
                  {props.clearLabel ?? "清空"}
                </Button>
              </Show>
              <IconButton
                type="button"
                icon="close-small"
                variant="ghost"
                class="size-6 text-text-weak hover:text-text-strong"
                onClick={props.onClose}
                aria-label="Close"
              />
            </div>
          </div>

          <div class="p-2 border-b border-border-weak-base">
            <div class="relative">
              <Icon name="magnifying-glass" class="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-text-weak" />
              <input
                type="text"
                value={filter()}
                onInput={(e) => onInput(e.currentTarget.value)}
                placeholder={props.searchPlaceholder ?? "搜索技能..."}
                class="w-full h-8 pl-8 pr-3 rounded-md bg-background-base text-13-regular text-text-strong placeholder:text-text-weak focus:outline-none border border-border-weak-base focus:border-border-base"
              />
            </div>
          </div>

          <div class="flex-1 overflow-y-auto no-scrollbar p-3">
            <Show when={!loading() || skills().length > 0} fallback={<Spinner class="size-4 m-auto" />}>
              <Show
                when={flat().length > 0}
                fallback={
                  <div class="flex flex-col items-center justify-center gap-2 py-8 text-text-weaker">
                    <Icon name="checklist" class="size-8 opacity-50" />
                    <span class="text-12-regular">{props.emptyLabel ?? "暂无外部技能"}</span>
                  </div>
                }
              >
                <div class="flex flex-col gap-2">
                  <For each={pagedSkills()}>
                    {(skill) => {
                      const name = skill.name
                      const isSelected = () => selectedSet().has(name)
                      const isPreview = () => preview() === name
                      return (
                        <div
                          class="group relative flex items-start gap-2 px-3 py-2 rounded-lg cursor-pointer transition-all border shadow-sm"
                          classList={{
                            "bg-surface-interactive-base/25 border-border-interactive-base ring-1 ring-inset ring-border-interactive-base/30": isSelected(),
                            "bg-surface-base-hover border-border-weak-base": isPreview() && !isSelected(),
                            "hover:bg-surface-base-hover hover:border-border-weak-base": !isSelected() && !isPreview(),
                          }}
                          onClick={() => togglePreview(name)}
                          onMouseEnter={() => setActive(name)}
                        >
                          <Show when={isSelected()}>
                            <div class="absolute left-0 top-2 bottom-2 w-1.5 rounded-r-full bg-icon-interactive-base" />
                          </Show>
                          <div class="pt-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                            <Checkbox checked={isSelected()} onChange={() => toggle(name)} />
                          </div>
                          <div class="flex-1 min-w-0">
                            <div class="flex items-center gap-2">
                              <div class="text-13-medium text-text-strong truncate">{name}</div>
                              <Show when={skill.source}>
                                <span
                                  class="text-12-medium px-1.5 py-0.5 rounded-md border shrink-0"
                                  classList={{
                                    "bg-surface-info-base/40 text-text-interactive-base border-border-info-base/40": skill.source === "external",
                                    "bg-surface-raised-base text-text-weak border-border-weak-base": skill.source === "builtin",
                                  }}
                                >
                                  {skill.source === "builtin" ? "内置" : "外部"}
                                </span>
                              </Show>
                            </div>
                            <div class="text-12-regular text-text-weaker line-clamp-2 leading-snug mt-0.5">{skill.description}</div>
                            <Show when={skill.category}>
                              <div class="mt-1.5 flex flex-wrap gap-1">
                                <span class="text-12-medium px-2 py-0.5 rounded-full bg-surface-raised-base text-text-weak border border-border-weak-base truncate max-w-full">
                                  {skill.category}
                                </span>
                              </div>
                            </Show>
                          </div>
                        </div>
                      )
                    }}
                  </For>
                </div>
                <Show when={hasMore()}>
                  <Button
                    variant="ghost"
                    size="small"
                    class="w-full mt-2 py-2 border border-dashed border-border-weak-base rounded-xl hover:bg-surface-base-hover hover:border-border-base"
                    onClick={() => setShown((n) => n + PAGE_SIZE)}
                  >
                    {props.loadMoreLabel?.(flat().length - shown()) ?? `加载更多（剩余 ${flat().length - shown()} 项）`}
                  </Button>
                </Show>
              </Show>
            </Show>
          </div>

          <Show when={skills().length > 0 || props.selected.length > 0}>
            <div class="flex items-center justify-between px-3 py-2 border-t border-border-weak-base text-11-regular text-text-weaker">
              <span>{props.totalCountLabel?.(skills().length) ?? `共 ${skills().length} 个外部技能`}</span>
              <Show when={props.selected.length > 0}>
                <span>{props.selectedCountLabel?.(props.selected.length) ?? `已选择 ${props.selected.length} 项`}</span>
              </Show>
            </div>
          </Show>
        </div>

        <div class="flex-1 flex flex-col min-w-0 bg-surface-base rounded-r-xl">
          <Show
            when={preview()}
            keyed
            fallback={
              <div class="flex-1 flex flex-col items-center justify-center gap-2 p-4 text-text-weaker">
                <Icon name="eye" class="size-8 opacity-50" />
                <span class="text-12-regular text-center">{props.previewHint ?? "点击左侧技能查看详情"}</span>
              </div>
            }
          >
            {(name) => (
              <div class="flex flex-col h-full">
                <div class="flex items-start justify-between px-4 py-3 border-b border-border-weak-base gap-3">
                  <span class="text-13-medium text-text-strong break-words leading-snug">{name}</span>
                  <IconButton
                    type="button"
                    icon="close-small"
                    variant="ghost"
                    class="size-5 text-text-weak hover:text-text-strong shrink-0 mt-0.5"
                    onClick={() => setPreview(null)}
                    aria-label="Close preview"
                  />
                </div>
                <div class="flex-1 overflow-y-auto no-scrollbar p-4">
                  <Show when={!previewStore[name]?.loading} fallback={<Spinner class="size-4" />}>
                    <Show
                      when={previewStore[name]?.content}
                      fallback={<span class="text-12-regular text-text-weaker">暂无内容</span>}
                    >
                      <Markdown text={previewStore[name]!.content} class="text-12-regular text-text-base break-words" />
                    </Show>
                  </Show>
                </div>
              </div>
            )}
          </Show>
        </div>
      </div>
    </Dialog>
  )
}
