export const deepLinkEvent = "hivehack:deep-link"

export const parseDeepLink = (input: string) => {
  if (!input.startsWith("hivehack://")) return
  if (typeof URL.canParse === "function" && !URL.canParse(input)) return
  const url = (() => {
    try {
      return new URL(input)
    } catch {
      return undefined
    }
  })()
  if (!url) return
  if (url.hostname !== "open-project") return
  const directory = url.searchParams.get("directory")
  if (!directory) return
  return directory
}

export const collectOpenProjectDeepLinks = (urls: string[]) =>
  urls.map(parseDeepLink).filter((directory): directory is string => !!directory)

type HiveHackWindow = Window & {
  __HIVEHACK__?: {
    deepLinks?: string[]
  }
}

export const drainPendingDeepLinks = (target: HiveHackWindow) => {
  const pending = target.__HIVEHACK__?.deepLinks ?? []
  if (pending.length === 0) return []
  if (target.__HIVEHACK__) target.__HIVEHACK__.deepLinks = []
  return pending
}
