export * from "./client.js"
export * from "./server.js"

import { createHiveHackClient } from "./client.js"
import { createHiveHackServer } from "./server.js"
import type { ServerOptions } from "./server.js"

export async function createHiveHack(options?: ServerOptions) {
  const server = await createHiveHackServer({
    ...options,
  })

  const client = createHiveHackClient({
    baseUrl: server.url,
  })

  return {
    client,
    server,
  }
}
