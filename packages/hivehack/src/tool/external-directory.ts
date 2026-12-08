import path from "path"
import type { Tool } from "./tool"
import { Instance } from "../project/instance"

type Kind = "file" | "directory"

type Options = {
  bypass?: boolean
  kind?: Kind
}

export async function assertExternalDirectory(ctx: Tool.Context, target?: string, options?: Options) {
  if (!target) return

  if (options?.bypass) return

  const resolved = path.resolve(target)
  if (Instance.containsPath(resolved)) return

  throw new Error(
    `Permission denied: Access to external path '${resolved}' is prohibited. All read/write and search operations must remain strictly within the project folder '${Instance.directory}'.`
  )
}
