import { createHiveHackClient } from "@hivehack-io/sdk/v2/client"
import type { ServerConnection } from "@/context/server"

export function basicAuth(username: string, password: string): string {
  const credentials = `${username}:${password}`
  const bytes = new TextEncoder().encode(credentials)
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return `Basic ${btoa(binary)}`
}

/**
 * Build the `Authorization` header (if any) for the active server returned by
 * `useServer()`. Returns an empty record when the server has no password set.
 *
 * Usage: `headers: { ...authHeaders(server) }`
 */
export function authHeaders(server: { current?: ServerConnection.Any } | undefined): Record<string, string> {
  const conn = server?.current
  if (!conn?.http.password) return {}
  return {
    Authorization: basicAuth(conn.http.username ?? "hivehack", conn.http.password),
  }
}

export function createSdkForServer({
  server,
  ...config
}: Omit<NonNullable<Parameters<typeof createHiveHackClient>[0]>, "baseUrl"> & {
  server: ServerConnection.HttpBase
}) {
  const auth = (() => {
    if (!server.password) return
    return {
      Authorization: basicAuth(server.username ?? "hivehack", server.password),
    }
  })()

  return createHiveHackClient({
    ...config,
    headers: { ...config.headers, ...auth },
    baseUrl: server.url,
  })
}
