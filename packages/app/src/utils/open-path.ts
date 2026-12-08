import { showToast } from "@hivehack-io/ui/toast"
import { useLanguage } from "@/context/language"

/** Result of "open this local path in the OS". `error` is either `not-found`
 *  (the path never reached the shell), `unsupported` (no bridge available) or
 *  the shell's own message. */
export type OpenPathResult = { ok: boolean; error?: string; path?: string }

type Bridge = {
  openPath?: (path: string) => Promise<OpenPathResult | string | void>
}

const bridge = () => {
  if (typeof window === "undefined") return
  return (window as unknown as { hivehackDesktop?: Bridge }).hivehackDesktop
}

/** Whether this build can hand a path to the OS at all. */
export const canOpenPath = () => !!bridge()?.openPath

/**
 * Open a local path, normalising every transport into one shape.
 *
 * The desktop bridge used to resolve with the shell's raw error string (empty
 * on success), which callers silently dropped — a missing file then surfaced as
 * the Windows "找不到文件" modal instead of an in-app message. Callers should
 * check `ok` and report failures through `showOpenFailure`.
 */
export async function openLocalPath(
  target: string,
  fallback?: (path: string) => Promise<unknown>,
): Promise<OpenPathResult> {
  const desktop = bridge()
  try {
    if (desktop?.openPath) {
      const result = await desktop.openPath(target)
      if (typeof result === "string") {
        return result ? { ok: false, error: result, path: target } : { ok: true, path: target }
      }
      return result ?? { ok: true, path: target }
    }
    if (fallback) {
      await fallback(target)
      return { ok: true, path: target }
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), path: target }
  }
  return { ok: false, error: "unsupported", path: target }
}

/** Surface an open failure as a toast, with the path as the description so the
 *  user can see exactly what could not be opened. */
export function showOpenFailure(language: ReturnType<typeof useLanguage>, result: OpenPathResult) {
  const missing = result.error === "not-found"
  showToast({
    variant: "error",
    title: language.t(missing ? "toast.file.openFailed.missing" : "toast.file.openFailed.title"),
    description: result.path ?? result.error ?? "",
  })
}
