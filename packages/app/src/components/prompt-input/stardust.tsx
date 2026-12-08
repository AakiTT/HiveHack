import { Component, createMemo, Index, mergeProps, splitProps } from "solid-js"

interface StardustBarProps {
  active: boolean
  cols?: number
  rows?: number
  height?: number | string
  gap?: number
  class?: string
}

export const StardustBar: Component<StardustBarProps> = (props) => {
  const merged = mergeProps({ cols: 48, rows: 3, height: 10, gap: 1 }, props)
  const [, rest] = splitProps(merged, ["active", "cols", "rows", "height", "gap"])

  const cells = createMemo(() => {
    const total = merged.cols * merged.rows
    return Array.from({ length: total }, (_, i) => {
      const col = i % merged.cols
      const row = Math.floor(i / merged.cols)
      const stagger = col / merged.cols + row * 0.08
      const twinkle = 0.4 + Math.random() * 0.6
      return { id: i, col, row, stagger, twinkle }
    })
  })

  const heightValue = createMemo(() =>
    typeof merged.height === "number" ? `${merged.height}px` : merged.height,
  )

  return (
    <div
      {...rest}
      class={`pointer-events-none overflow-hidden rounded-full ${merged.class ?? ""}`}
      classList={{
        "opacity-0": !merged.active,
        "opacity-100": merged.active,
      }}
      style={{
        height: heightValue(),
        width: "100%",
        transition: "opacity 0.4s ease",
      }}
    >
      <div
        style={{
          display: "grid",
          "grid-template-columns": `repeat(${merged.cols}, 1fr)`,
          "grid-template-rows": `repeat(${merged.rows}, 1fr)`,
          gap: `${merged.gap}px`,
          width: "100%",
          height: "100%",
        }}
      >
        <Index each={cells()}>
          {(cell) => (
            <div
              class="stardust-cell"
              style={{
                "--stardust-stagger": `${cell().stagger}`,
                "--stardust-twinkle": `${cell().twinkle}`,
              }}
            />
          )}
        </Index>
      </div>
    </div>
  )
}

export const PromptStardust: Component<{ active: boolean }> = (props) => (
  <StardustBar active={props.active} cols={48} rows={3} height={10} />
)
