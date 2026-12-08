import { Component, For, Show } from "solid-js"
import { IconButton } from "@hivehack-io/ui/icon-button"
import { Tooltip } from "@hivehack-io/ui/tooltip"

type SkillChipsProps = {
  skills: string[]
  onRemove: (name: string) => void
  removeLabel?: string
}

export const SkillChips: Component<SkillChipsProps> = (props) => {
  return (
    <Show when={props.skills.length > 0}>
      <div class="flex flex-nowrap items-start gap-2 p-2 overflow-x-auto no-scrollbar">
        <For each={props.skills}>
          {(name) => (
            <Tooltip value={name} placement="top" openDelay={1000}>
              <div class="group shrink-0 flex items-center gap-1.5 rounded-[6px] pl-2 pr-1 py-1 max-w-[240px] h-8 transition-all shadow-xs-border hover:shadow-xs-border-hover bg-background-stronger">
                <span class="shrink-0 size-2 rounded-full bg-icon-info-base" />
                <span class="text-11-regular text-text-strong truncate">{name}</span>
                <IconButton
                  type="button"
                  icon="close-small"
                  variant="ghost"
                  class="ml-auto size-3.5 text-text-weak hover:text-text-strong transition-all"
                  onClick={(e) => {
                    e.stopPropagation()
                    props.onRemove(name)
                  }}
                  aria-label={props.removeLabel ?? "Remove skill"}
                />
              </div>
            </Tooltip>
          )}
        </For>
      </div>
    </Show>
  )
}
