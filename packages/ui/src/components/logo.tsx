import type { ComponentProps } from "solid-js"

// HiveHack logo family
// - Mark: small square glyph (16+) for favicons, menus, avatars
// - Splash: startup/intro surface with glyph + wordmark
// - Logo: full wordmark for welcome/hero surfaces
// Symbology: honeycomb cell (Hive — swarm intel) pierced by a bolt (Hack — breach).
// All strokes/fills use currentColor so theme swap and a11y inversion just work.

const GLYPH = (
  <>
    <path
      d="M 57.11 46.50 L 32.00 61.00 L 6.89 46.50 L 6.89 17.50 L 32.00 3.00 L 57.11 17.50 Z M 51.92 43.50 L 32.00 55.00 L 12.08 43.50 L 12.08 20.50 L 32.00 9.00 L 51.92 20.50 Z"
      fill="currentColor"
      fill-rule="evenodd"
    />
    <path d="M 36.80 15.40 L 24.80 31.80 L 30.40 31.80 L 26.40 45.80 L 39.60 29.00 L 33.60 29.00 Z" fill="currentColor" />
  </>
)

export const Mark = (props: { class?: string }) => (
  <svg
    data-component="logo-mark"
    classList={{ [props.class ?? ""]: !!props.class }}
    viewBox="0 0 64 64"
    fill="none"
    color="var(--icon-strong-base)"
    xmlns="http://www.w3.org/2000/svg"
  >
    {GLYPH}
  </svg>
)

const Wordmark = () => (
  <>
    <g transform="translate(22, 26)">{GLYPH}</g>
    <text
      x="108"
      y="66"
      font-family="system-ui, sans-serif"
      font-size="42"
      font-weight="700"
      letter-spacing="-1.4"
      fill="currentColor"
    >
      HiveHack
    </text>
    <text
      x="108"
      y="92"
      font-family="system-ui, sans-serif"
      font-size="11"
      font-weight="700"
      letter-spacing="2.8"
      opacity="0.62"
      fill="currentColor"
    >
      OFFENSIVE SECURITY AGENT
    </text>
  </>
)

export const Splash = (props: Pick<ComponentProps<"svg">, "ref" | "class">) => (
  <svg
    ref={props.ref}
    data-component="logo-splash"
    classList={{ [props.class ?? ""]: !!props.class }}
    viewBox="0 0 340 120"
    fill="none"
    color="var(--icon-strong-base)"
    xmlns="http://www.w3.org/2000/svg"
  >
    <Wordmark />
  </svg>
)

export const Logo = (props: { class?: string }) => (
  <svg
    data-component="logo-full"
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 340 120"
    fill="none"
    color="var(--icon-strong-base)"
    classList={{ [props.class ?? ""]: !!props.class }}
  >
    <Wordmark />
  </svg>
)
