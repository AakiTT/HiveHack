export class TimeoutError extends Error {
  constructor(public readonly ms: number) {
    super(`Operation timed out after ${ms}ms`)
    this.name = "TimeoutError"
  }
}

export function timeoutSignal(ms: number, signal?: AbortSignal): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController()
  const id = setTimeout(() => controller.abort(new TimeoutError(ms)), ms)
  const handler = () => controller.abort(signal?.reason)
  signal?.addEventListener("abort", handler, { once: true })
  return {
    signal: controller.signal,
    clear: () => {
      clearTimeout(id)
      signal?.removeEventListener("abort", handler)
    },
  }
}

export async function withTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  ms: number | undefined,
  signal?: AbortSignal,
): Promise<T> {
  if (ms === undefined) return fn(signal ?? new AbortController().signal)
  const t = timeoutSignal(ms, signal)
  const work = fn(t.signal)
  // If the timeout wins, `work` keeps running in the background; swallow its
  // eventual rejection so it never surfaces as an unhandled rejection.
  work.catch(() => {})
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    // Race instead of plain await: fn's awaits (bus publishes, lock chains,
    // child processes) may not observe the abort signal, so the abort alone
    // can never bound the wait.
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TimeoutError(ms)), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
    t.clear()
  }
}
