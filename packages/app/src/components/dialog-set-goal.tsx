import { createSignal, Show } from "solid-js"
import { Dialog } from "@hivehack-io/ui/dialog"
import { Button } from "@hivehack-io/ui/button"
import { TextField } from "@hivehack-io/ui/text-field"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { useLanguage } from "@/context/language"

export function DialogSetGoal(props: { initial?: string; onSelect: (text: string) => void }) {
  const dialog = useDialog()
  const language = useLanguage()
  const [text, setText] = createSignal(props.initial ?? "")

  const apply = () => {
    const value = text().trim()
    if (!value) return
    props.onSelect(value)
    dialog.close()
  }

  return (
    <Dialog title={language.t("dialog.goal.title")} description={language.t("dialog.goal.description")}>
      <div class="flex flex-col gap-2 p-3 min-w-[420px] max-w-[640px]">
        <TextField
          multiline
          value={text()}
          onChange={setText}
          placeholder={language.t("dialog.goal.placeholder")}
          onKeyDown={(e: KeyboardEvent) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              apply()
            }
          }}
        />
        <div class="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button variant="primary" disabled={!text().trim()} onClick={apply}>
            {language.t("dialog.goal.apply")}
          </Button>
        </div>
        <Show when={props.initial}>
          <div class="text-11-regular text-text-weak">{language.t("dialog.goal.replaceHint")}</div>
        </Show>
      </div>
    </Dialog>
  )
}

export function DialogGoalCompleted(props: {
  goal?: string
  summary: string
  onConfirm: () => void
  onKeep: () => void
}) {
  const dialog = useDialog()
  const language = useLanguage()

  return (
    <Dialog
      title={language.t("dialog.goal.completed.title")}
      description={language.t("dialog.goal.completed.description")}
    >
      <div class="flex flex-col gap-3 p-3 min-w-[420px] max-w-[640px]">
        <Show when={props.goal}>
          <div class="flex items-start gap-2 rounded-lg bg-surface-raised-base border border-border-weak-base px-3 py-2">
            <span class="shrink-0 inline-flex items-center rounded px-1.5 py-0.5 text-10-medium font-semibold text-white bg-icon-success-base">
              {language.t("session.goal.badge")}
            </span>
            <span class="text-13-regular text-text-strong break-words min-w-0">{props.goal}</span>
          </div>
        </Show>
        <div class="text-13-regular text-text-weak break-words whitespace-pre-wrap">{props.summary}</div>
        <div class="flex justify-end gap-2 pt-1">
          <Button
            variant="ghost"
            onClick={() => {
              props.onKeep()
              dialog.close()
            }}
          >
            {language.t("dialog.goal.completed.keep")}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              props.onConfirm()
              dialog.close()
            }}
          >
            {language.t("dialog.goal.completed.confirm")}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
