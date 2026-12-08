let proxy: string | undefined

export function setHttpProxy(url: string | undefined) {
  proxy = url?.trim() || undefined
}

export function getHttpProxy() {
  return proxy
}

/**
 * Wrap a fetch call with proxy-retry logic.
 * If the initial fetch throws a connection error and a proxy is configured,
 * retry the same request through the proxy.
 */
export async function fetchWithProxyRetry(
  input: string | URL | Request,
  init?: RequestInit & { tls?: { rejectUnauthorized: boolean }; proxy?: string },
): Promise<Response> {
  try {
    return await fetch(input, init as any)
  } catch (err) {
    if (!proxy) throw err
    if (!isConnectionError(err)) throw err
    return await fetch(input, { ...init, proxy } as any)
  }
}

function isConnectionError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const msg = err.message.toLowerCase()
  return (
    msg.includes("unable to connect") ||
    msg.includes("econnrefused") ||
    msg.includes("enotfound") ||
    msg.includes("etimedout") ||
    msg.includes("econnreset") ||
    msg.includes("fetch failed") ||
    msg.includes("network") ||
    msg.includes("socket hang up") ||
    err.name === "ConnectionError" ||
    err.name === "TypeError"
  )
}
