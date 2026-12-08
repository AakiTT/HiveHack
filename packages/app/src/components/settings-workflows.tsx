import { Component, For, Show, createMemo, createResource, createSignal } from "solid-js"
import { Icon } from "@hivehack-io/ui/icon"
import { Button } from "@hivehack-io/ui/button"
import { IconButton } from "@hivehack-io/ui/icon-button"
import { TextField } from "@hivehack-io/ui/text-field"
import { Spinner } from "@hivehack-io/ui/spinner"
import { showToast } from "@hivehack-io/ui/toast"
import { useGlobalSDK } from "@/context/global-sdk"
import { useLanguage } from "@/context/language"

type Workflow = {
  name: string
  description?: string
  steps: string[]
}

function slugify(input: string) {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, "-")
    .slice(0, 40)
}

function generateWorkflowID(name: string) {
  const base = slugify(name) || "workflow"
  const suffix = Math.random().toString(36).slice(2, 8)
  return `${base}-${suffix}`
}

export const SettingsWorkflows: Component = () => {
  const sdk = useGlobalSDK()
  const language = useLanguage()

  const [workflows, { refetch }] = createResource(async () => {
    const res = await sdk.client.global.workflows.list().catch(() => null)
    return (res?.data ?? {}) as Record<string, Workflow>
  })

  const [editingID, setEditingID] = createSignal<string | null>(null)
  const [editName, setEditName] = createSignal("")
  const [editDescription, setEditDescription] = createSignal("")
  const [editSteps, setEditSteps] = createSignal<string[]>([])
  const [search, setSearch] = createSignal("")
  const [saving, setSaving] = createSignal(false)

  const isNew = createMemo(() => {
    const id = editingID()
    return id ? !(id in (workflows.latest ?? {})) : true
  })

  const workflowList = createMemo(() => {
    const all = workflows.latest ?? {}
    const q = search().toLowerCase().trim()
    return Object.entries(all)
      .map(([id, w]) => ({ id, ...w }))
      .filter((w) => !q || w.name.toLowerCase().includes(q) || (w.description ?? "").toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name))
  })

  const startAdd = () => {
    setEditingID(generateWorkflowID("新工作流"))
    setEditName("")
    setEditDescription("")
    setEditSteps([""])
  }

  const startEdit = (id: string, w: Workflow) => {
    setEditingID(id)
    setEditName(w.name)
    setEditDescription(w.description ?? "")
    setEditSteps(w.steps.length ? [...w.steps] : [""])
  }

  const cancelEdit = () => {
    setEditingID(null)
    setEditName("")
    setEditDescription("")
    setEditSteps([])
  }

  const addStep = () => {
    setEditSteps((steps) => [...steps, ""])
  }

  const removeStep = (index: number) => {
    setEditSteps((steps) => steps.filter((_, i) => i !== index))
  }

  const moveStep = (index: number, direction: -1 | 1) => {
    const target = index + direction
    if (target < 0 || target >= editSteps().length) return
    setEditSteps((steps) => {
      const next = [...steps]
      const temp = next[index]
      next[index] = next[target]
      next[target] = temp
      return next
    })
  }

  const updateStep = (index: number, value: string) => {
    setEditSteps((steps) => {
      const next = [...steps]
      next[index] = value
      return next
    })
  }

  const saveWorkflow = async () => {
    const id = editingID()
    if (!id) return
    const name = editName().trim()
    if (!name) {
      showToast({ variant: "error", title: "工作流名称不能为空" })
      return
    }
    const steps = editSteps().map((s) => s.trim()).filter(Boolean)
    if (steps.length === 0) {
      showToast({ variant: "error", title: "至少需要一条步骤 prompt" })
      return
    }

    setSaving(true)
    try {
      const workflow: Workflow = {
        name,
        description: editDescription().trim() || undefined,
        steps,
      }
      const res = (await sdk.client.global.workflows.set({ id, workflow })) as { error?: unknown }
      if (res.error) {
        showToast({ variant: "error", title: "保存失败", description: String(res.error) })
        return
      }
      showToast({ variant: "success", title: "工作流已保存" })
      await refetch()
      cancelEdit()
    } catch (err) {
      showToast({ variant: "error", title: "保存失败", description: err instanceof Error ? err.message : String(err) })
    } finally {
      setSaving(false)
    }
  }

  const deleteWorkflow = async (id: string) => {
    if (!confirm(language.t("settings.workflows.confirmDelete", { name: workflows.latest?.[id]?.name ?? id }))) return
    try {
      const res = (await sdk.client.global.workflows.delete({ id })) as { error?: unknown }
      if (res.error) {
        showToast({ variant: "error", title: "删除失败", description: String(res.error) })
        return
      }
      showToast({ variant: "success", title: "工作流已删除" })
      if (editingID() === id) cancelEdit()
      await refetch()
    } catch (err) {
      showToast({ variant: "error", title: "删除失败", description: err instanceof Error ? err.message : String(err) })
    }
  }

  return (
    <div class="flex flex-col h-full overflow-hidden">
      <Show
        when={editingID()}
        fallback={
          <>
            <div class="shrink-0 flex items-center justify-between gap-3 px-4 sm:px-8 py-3 border-b border-border-weak-base">
              <div class="flex items-center gap-2">
                <h2 class="text-14-medium text-text-strong">{language.t("settings.workflows.title")}</h2>
                <span class="text-12-regular text-text-weaker">{workflowList().length} 个工作流</span>
              </div>
              <div class="flex items-center gap-2">
                <div class="flex items-center gap-1 px-2 h-7 rounded-md bg-surface-base border border-border-weak-base">
                  <Icon name="magnifying-glass" class="text-icon-weak-base" size="small" />
                  <TextField
                    variant="ghost"
                    type="text"
                    value={search()}
                    onChange={(v) => setSearch(v)}
                    placeholder={language.t("settings.workflows.search")}
                    class="text-12-regular w-32"
                  />
                </div>
                <Button size="small" onClick={startAdd}>
                  <Icon name="plus-small" size="small" />
                  {language.t("settings.workflows.add")}
                </Button>
              </div>
            </div>

            <div class="flex-1 overflow-y-auto no-scrollbar px-4 sm:px-8 pb-6">
              <div class="flex flex-col gap-1 pt-3 max-w-[720px] mx-auto w-full">
                <For each={workflowList()}>
                  {(w) => (
                    <div
                      class="flex items-center gap-3 px-3 py-2.5 rounded-lg border border-border-weak-base hover:bg-surface-raised-base transition-colors cursor-pointer group"
                      onClick={() => startEdit(w.id, w)}
                    >
                      <div class="shrink-0 flex items-center justify-center size-8 rounded-lg text-[11px] font-bold uppercase bg-surface-raised-base border border-border-weak-base text-text-weaker">
                        {w.name.slice(0, 2)}
                      </div>
                      <div class="flex flex-col gap-0.5 min-w-0 flex-1">
                        <span class="text-13-medium text-text-strong truncate">{w.name}</span>
                        <Show when={w.description}>
                          <span class="text-11-regular text-text-weaker truncate">{w.description}</span>
                        </Show>
                      </div>
                      <span class="text-[10px] shrink-0 px-2 py-0.5 rounded-full bg-surface-raised-base text-text-weaker">
                        {w.steps.length} 步骤
                      </span>
                      <div class="shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" onClick={(e) => e.stopPropagation()}>
                        <IconButton
                          icon="trash"
                          variant="ghost"
                          size="small"
                          title={language.t("common.delete")}
                          onClick={() => deleteWorkflow(w.id)}
                        />
                      </div>
                    </div>
                  )}
                </For>
                <Show when={workflowList().length === 0}>
                  <div class="flex flex-col items-center justify-center py-12 text-text-weaker text-13-regular gap-3">
                    <Icon name="checklist" size="large" class="text-icon-weak-base" />
                    <span>{search() ? language.t("settings.workflows.emptySearch") : language.t("settings.workflows.empty")}</span>
                    <Button size="small" variant="secondary" onClick={startAdd}>
                      {language.t("settings.workflows.add")}
                    </Button>
                  </div>
                </Show>
              </div>
            </div>
          </>
        }
      >
        <div class="shrink-0 flex items-center justify-between gap-3 px-4 sm:px-8 py-3 border-b border-border-weak-base">
          <div class="flex items-center gap-2">
            <IconButton icon="arrow-left" variant="ghost" size="small" onClick={cancelEdit} />
            <h2 class="text-14-medium text-text-strong">
              {isNew() ? language.t("settings.workflows.new") : language.t("settings.workflows.edit", { name: editName() || (editingID() ?? "") })}
            </h2>
          </div>
          <div class="flex items-center gap-2">
            <Show when={!isNew()}>
              <Button size="small" onClick={() => deleteWorkflow(editingID()!)} class="text-red-400 hover:text-red-300">
                <Icon name="trash" size="small" />
                {language.t("common.delete")}
              </Button>
            </Show>
            <Button size="small" onClick={cancelEdit}>{language.t("common.cancel")}</Button>
            <Button size="small" variant="primary" onClick={saveWorkflow} disabled={saving()}>
              {saving() ? <Spinner class="size-4" /> : null}
              {language.t("common.save")}
            </Button>
          </div>
        </div>

        <div class="flex-1 overflow-y-auto no-scrollbar px-4 sm:px-8 pb-8">
          <div class="flex flex-col gap-5 pt-4 max-w-[600px] mx-auto w-full">
            <div class="flex flex-col gap-1.5">
              <label class="text-12-medium text-text-base">{language.t("settings.workflows.name")}</label>
              <TextField
                value={editName()}
                onChange={(v) => setEditName(v)}
                placeholder={language.t("settings.workflows.namePlaceholder")}
                class="w-full"
              />
            </div>

            <div class="flex flex-col gap-1.5">
              <label class="text-12-medium text-text-base">{language.t("settings.workflows.description")}</label>
              <TextField
                value={editDescription()}
                onChange={(v) => setEditDescription(v)}
                placeholder={language.t("settings.workflows.descriptionPlaceholder")}
                class="w-full"
              />
            </div>

            <div class="flex flex-col gap-3">
              <div class="flex items-center justify-between">
                <label class="text-12-medium text-text-base">{language.t("settings.workflows.steps")}</label>
                <Button size="small" variant="secondary" onClick={addStep}>
                  <Icon name="plus-small" size="small" />
                  {language.t("settings.workflows.addStep")}
                </Button>
              </div>
              <div class="flex flex-col gap-2">
                <For each={editSteps()}>
                  {(step, index) => (
                    <div class="flex items-start gap-2 p-3 rounded-lg border border-border-weak-base bg-surface-base">
                      <span class="shrink-0 text-12-medium text-text-weaker pt-2">{index() + 1}</span>
                      <textarea
                        value={step}
                        onInput={(e) => updateStep(index(), e.currentTarget.value)}
                        placeholder={language.t("settings.workflows.stepPlaceholder")}
                        class="flex-1 min-h-[80px] px-3 py-2 rounded-lg border border-border-weak-base bg-surface-inset-base text-13-regular text-text-base resize-y focus:outline-none focus:border-icon-brand-base placeholder:text-text-weaker"
                      />
                      <div class="shrink-0 flex flex-col gap-1">
                        <IconButton
                          icon="arrow-up"
                          variant="ghost"
                          size="small"
                          title={language.t("common.moveUp")}
                          disabled={index() === 0}
                          onClick={() => moveStep(index(), -1)}
                        />
                        <IconButton
                          icon="chevron-down"
                          variant="ghost"
                          size="small"
                          title={language.t("common.moveDown")}
                          disabled={index() === editSteps().length - 1}
                          onClick={() => moveStep(index(), 1)}
                        />
                        <IconButton
                          icon="trash"
                          variant="ghost"
                          size="small"
                          title={language.t("common.delete")}
                          onClick={() => removeStep(index())}
                        />
                      </div>
                    </div>
                  )}
                </For>
              </div>
            </div>
          </div>
        </div>
      </Show>
    </div>
  )
}
