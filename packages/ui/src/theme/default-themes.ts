import type { DesktopTheme } from "./types"
import cs1ThemeJson from "./themes/cs-1.json"
import tokyoThemeJson from "./themes/tokyonight.json"
import draculaThemeJson from "./themes/dracula.json"
import monokaiThemeJson from "./themes/monokai.json"
import solarizedThemeJson from "./themes/solarized.json"
import nordThemeJson from "./themes/nord.json"
import catppuccinThemeJson from "./themes/catppuccin.json"
import ayuThemeJson from "./themes/ayu.json"
import oneDarkProThemeJson from "./themes/onedarkpro.json"
import shadesOfPurpleThemeJson from "./themes/shadesofpurple.json"
import starfieldThemeJson from "./themes/starfield.json"
import nightowlThemeJson from "./themes/nightowl.json"
import vesperThemeJson from "./themes/vesper.json"
import carbonfoxThemeJson from "./themes/carbonfox.json"
import gruvboxThemeJson from "./themes/gruvbox.json"
import auraThemeJson from "./themes/aura.json"
import agent31ThemeJson from "./themes/agent31.json"
import cyberThemeJson from "./themes/cyber.json"
import neonThemeJson from "./themes/neon.json"
import plasmaThemeJson from "./themes/plasma.json"
import infernoThemeJson from "./themes/inferno.json"
import matrixThemeJson from "./themes/matrix.json"

export const cs1Theme = cs1ThemeJson as DesktopTheme
export const tokyonightTheme = tokyoThemeJson as DesktopTheme
export const draculaTheme = draculaThemeJson as DesktopTheme
export const monokaiTheme = monokaiThemeJson as DesktopTheme
export const solarizedTheme = solarizedThemeJson as DesktopTheme
export const nordTheme = nordThemeJson as DesktopTheme
export const catppuccinTheme = catppuccinThemeJson as DesktopTheme
export const ayuTheme = ayuThemeJson as DesktopTheme
export const oneDarkProTheme = oneDarkProThemeJson as DesktopTheme
export const shadesOfPurpleTheme = shadesOfPurpleThemeJson as DesktopTheme
export const starfieldTheme = starfieldThemeJson as DesktopTheme
export const nightowlTheme = nightowlThemeJson as DesktopTheme
export const vesperTheme = vesperThemeJson as DesktopTheme
export const carbonfoxTheme = carbonfoxThemeJson as DesktopTheme
export const gruvboxTheme = gruvboxThemeJson as DesktopTheme
export const auraTheme = auraThemeJson as DesktopTheme
export const agent31Theme = agent31ThemeJson as DesktopTheme
export const cyberTheme = cyberThemeJson as DesktopTheme
export const neonTheme = neonThemeJson as DesktopTheme
export const plasmaTheme = plasmaThemeJson as DesktopTheme
export const infernoTheme = infernoThemeJson as DesktopTheme
export const matrixTheme = matrixThemeJson as DesktopTheme

// 深夜星空：在默认（agent31）配色基础上，仅将深色面板/背景改为半透明，
// 让位于底层的密集闪烁星点与流星透过毛玻璃透出。配色、品牌色与浅色模式
// 均与默认主题保持一致。
export const deepnightTheme: DesktopTheme = {
  ...agent31Theme,
  name: "深夜星空",
  id: "deepnight",
  dark: {
    seeds: agent31Theme.dark.seeds,
    overrides: {
      ...(agent31Theme.dark.overrides ?? {}),
      "background-base": "#0a0a0a4d",
      "background-weak": "#0e0e0e5c",
      "background-strong": "#08080866",
      "background-stronger": "#11111173",
      "surface-inset-base": "#0000004d",
      "surface-inset-base-hover": "#0000004d",
      "surface-inset-strong": "#00000099",
      "surface-inset-strong-hover": "#00000099",
      "surface-raised-strong": "#1e1e1ec4",
      "surface-raised-strong-hover": "#252525d4",
      "surface-raised-stronger": "#222222c4",
      "surface-raised-stronger-hover": "#2a2a2ad4",
      "surface-strong": "#1a1a1ac7",
      "surface-float-base": "#0a0a0aee",
      "surface-float-base-hover": "#141414ee",
      "input-base": "#141414d9",
      "input-hover": "#1a1a1ae0",
    },
  },
}

export const DEFAULT_THEMES: Record<string, DesktopTheme> = {
  agent31: agent31Theme,
  "cs-1": cs1Theme,
  aura: auraTheme,
  ayu: ayuTheme,
  carbonfox: carbonfoxTheme,
  catppuccin: catppuccinTheme,
  cyber: cyberTheme,
  deepnight: deepnightTheme,
  dracula: draculaTheme,
  gruvbox: gruvboxTheme,
  inferno: infernoTheme,
  matrix: matrixTheme,
  monokai: monokaiTheme,
  neon: neonTheme,
  nightowl: nightowlTheme,
  nord: nordTheme,
  onedarkpro: oneDarkProTheme,
  plasma: plasmaTheme,
  shadesofpurple: shadesOfPurpleTheme,
  starfield: starfieldTheme,
  solarized: solarizedTheme,
  tokyonight: tokyonightTheme,
  vesper: vesperTheme,
}
