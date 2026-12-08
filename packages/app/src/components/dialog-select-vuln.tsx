import { createMemo, createSignal, For, Show } from "solid-js"
import { useParams } from "@solidjs/router"
import { Dialog } from "@hivehack-io/ui/dialog"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { useSync } from "@/context/sync"
import type { Vulnerability } from "@hivehack-io/sdk/v2/client"
import { Button } from "@hivehack-io/ui/button"
import { Icon } from "@hivehack-io/ui/icon"
import { SEVERITY_COLOR, SEVERITY_LABEL, SEV_ORDER, STATUS_LABEL, buildVulnLabel } from "./dialog-select-vuln-helpers"

const key = (vuln: Vulnerability) => vuln.id ?? `${vuln.severity}:${vuln.title}:${vuln.endpoint ?? vuln.file ?? ""}`

export function DialogSelectVuln(props: { onSelect: (vulns: Vulnerability[]) => void }) {
  const sync = useSync()
  const params = useParams()
  const dialog = useDialog()
  const [selected, setSelected] = createSignal(new Set<string>())

  const items = createMemo(() => {
    const id = params.id
    if (!id) return []
    return (sync.data.vulnerability?.[id] ?? [])
      .slice()
      .sort((a, b) => (SEV_ORDER[a.severity] ?? 4) - (SEV_ORDER[b.severity] ?? 4))
  })

  const toggle = (vuln: Vulnerability) => {
    setSelected((prev) => {
      const next = new Set(prev)
      const id = key(vuln)
      if (next.has(id)) {
        next.delete(id)
        return next
      }
      next.add(id)
      return next
    })
  }

  const apply = () => {
    const picked = items().filter((vuln) => selected().has(key(vuln)))
    if (picked.length === 0) return
    dialog.close()
    props.onSelect(picked)
  }

  return (
    <Dialog class="pt-3 pb-2 !max-h-[540px] flex flex-col gap-0" transition>
      <div class="px-3 mb-2 text-13-regular text-text-weak">Select vulnerabilities to add as context</div>
      <Show
        when={items().length > 0}
        fallback={
          <div class="px-3 py-8 text-center text-13-regular text-text-weak">
            No vulnerabilities recorded for the current session
          </div>
        }
      >
        <div class="flex flex-col gap-1 overflow-y-auto px-2 pb-1 max-h-[420px]">
          <For each={items()}>
            {(vuln) => {
              const active = () => selected().has(key(vuln))
              return (
                <button
                  type="button"
                  class="w-full flex items-center gap-3 px-3 py-2 rounded-md hover:bg-surface-raised text-left transition-colors"
                  classList={{ "bg-surface-raised-base": active() }}
                  onClick={() => toggle(vuln)}
                >
                  <span
                    class="shrink-0 size-5 rounded border flex items-center justify-center"
                    classList={{
                      "bg-surface-brand-base border-surface-brand-base text-white": active(),
                      "border-border-base text-transparent": !active(),
                    }}
                  >
                    <Icon name="check-small" class="size-4" />
                  </span>
                  <div
                    class="shrink-0 w-1 self-stretch rounded-full min-h-[24px]"
                    style={{ background: SEVERITY_COLOR[vuln.severity] ?? "var(--border-base)" }}
                  />
                  <div class="flex-1 min-w-0">
                    <div class="text-13-regular text-text-strong truncate">{buildVulnLabel(vuln)}</div>
                    <div class="flex items-center gap-2 mt-0.5">
                      <span
                        class="text-12-regular"
                        style={{ color: SEVERITY_COLOR[vuln.severity] ?? "inherit" }}
                      >
                        {SEVERITY_LABEL[vuln.severity] ?? vuln.severity}
                      </span>
                      <span class="text-12-regular text-text-weak">
                        {STATUS_LABEL[vuln.status ?? "open"] ?? vuln.status}
                      </span>
                      <Show when={vuln.cwe_id}>
                        <span class="text-12-regular text-text-weak truncate max-w-[160px]">{vuln.cwe_id}</span>
                      </Show>
                    </div>
                  </div>
                </button>
              )
            }}
          </For>
        </div>
        <div class="flex justify-end gap-2 px-3 pt-2 border-t border-border-weak-base">
          <Button variant="ghost" onClick={() => dialog.close()}>
            Cancel
          </Button>
          <Button variant="primary" disabled={selected().size === 0} onClick={apply}>
            Add selected
          </Button>
        </div>
      </Show>
    </Dialog>
  )
}
