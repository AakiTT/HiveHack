import { describe, expect, test } from "bun:test"
import { TimeoutError, withTimeout } from "../../src/util/timeout"

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    const id = setTimeout(resolve, ms)
    signal?.addEventListener("abort", () => {
      clearTimeout(id)
      reject(signal.reason)
    }, { once: true })
  })
}

describe("util.timeout", () => {
  test("resolves when fn completes before timeout", async () => {
    const result = await withTimeout(() => sleep(10).then(() => "fast"), 100)
    expect(result).toBe("fast")
  })

  test("rejects with TimeoutError when fn exceeds timeout", async () => {
    const promise = withTimeout((signal) => sleep(200, signal), 50)
    await expect(promise).rejects.toBeInstanceOf(TimeoutError)
    await expect(promise).rejects.toThrow("Operation timed out after 50ms")
  })

  test("rejects with external abort reason when signal is aborted", async () => {
    const controller = new AbortController()
    const promise = withTimeout((signal) => sleep(200, signal), 100, controller.signal)
    controller.abort("user cancelled")
    await expect(promise).rejects.toThrow("user cancelled")
  })

  test("passes timeout signal to fn", async () => {
    let received: AbortSignal | undefined
    await withTimeout((signal) => {
      received = signal
      return Promise.resolve()
    }, 100)
    expect(received).toBeDefined()
    expect(received?.aborted).toBe(false)
  })
})
