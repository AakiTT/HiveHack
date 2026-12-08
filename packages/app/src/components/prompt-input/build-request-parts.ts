import { getFilename } from "@hivehack-io/util/path"
import { type AgentPartInput, type FilePartInput, type Part, type TextPartInput } from "@hivehack-io/sdk/v2/client"
import type { FileSelection } from "@/context/file"
import { encodeFilePath } from "@/context/file/path"
import type { AgentPart, ContextItem, FileAttachmentPart, ImageAttachmentPart, Prompt } from "@/context/prompt"
import { Identifier } from "@/utils/id"
import { buildVulnContextText } from "@/components/dialog-select-vuln-helpers"
import { buildMcpContextText } from "@/components/dialog-select-mcp-context"
import { buildGoalContextText } from "@/components/dialog-set-goal-helpers"

type PromptRequestPart = (TextPartInput | FilePartInput | AgentPartInput) & { id: string }

type BuildRequestPartsInput = {
  prompt: Prompt
  context: (ContextItem & { key: string })[]
  images: ImageAttachmentPart[]
  text: string
  messageID: string
  sessionID: string
  sessionDirectory: string
}

const absolute = (directory: string, path: string) => {
  if (path.startsWith("/")) return path
  if (/^[A-Za-z]:[\\/]/.test(path) || /^[A-Za-z]:$/.test(path)) return path
  if (path.startsWith("\\\\") || path.startsWith("//")) return path
  return `${directory.replace(/[\\/]+$/, "")}/${path}`
}

const fileQuery = (selection: FileSelection | undefined) =>
  selection ? `?start=${selection.startLine}&end=${selection.endLine}` : ""

const isFileAttachment = (part: Prompt[number]): part is FileAttachmentPart => part.type === "file"
const isAgentAttachment = (part: Prompt[number]): part is AgentPart => part.type === "agent"

const commentNote = (path: string, selection: FileSelection | undefined, comment: string) => {
  const start = selection ? Math.min(selection.startLine, selection.endLine) : undefined
  const end = selection ? Math.max(selection.startLine, selection.endLine) : undefined
  const range =
    start === undefined || end === undefined
      ? "this file"
      : start === end
        ? `line ${start}`
        : `lines ${start} through ${end}`
  return `The user made the following comment regarding ${range} of ${path}: ${comment}`
}

const toOptimisticPart = (part: PromptRequestPart, sessionID: string, messageID: string): Part => {
  if (part.type === "text") {
    return {
      id: part.id,
      type: "text",
      text: part.text,
      synthetic: part.synthetic,
      ignored: part.ignored,
      time: part.time,
      metadata: part.metadata,
      sessionID,
      messageID,
    }
  }
  if (part.type === "file") {
    return {
      id: part.id,
      type: "file",
      mime: part.mime,
      filename: part.filename,
      url: part.url,
      source: part.source,
      sessionID,
      messageID,
    }
  }
  return {
    id: part.id,
    type: "agent",
    name: part.name,
    source: part.source,
    sessionID,
    messageID,
  }
}

export function buildRequestParts(input: BuildRequestPartsInput) {
  const requestParts: PromptRequestPart[] = [
    {
      id: Identifier.ascending("part"),
      type: "text",
      text: input.text,
    },
  ]

  const files = input.prompt.filter(isFileAttachment).map((attachment) => {
    const path = absolute(input.sessionDirectory, attachment.path)
    return {
      id: Identifier.ascending("part"),
      type: "file",
      mime: "text/plain",
      url: `file://${encodeFilePath(path)}${fileQuery(attachment.selection)}`,
      filename: getFilename(attachment.path),
      source: {
        type: "file",
        text: {
          value: attachment.content,
          start: attachment.start,
          end: attachment.end,
        },
        path,
      },
    } satisfies PromptRequestPart
  })

  const agents = input.prompt.filter(isAgentAttachment).map((attachment) => {
    return {
      id: Identifier.ascending("part"),
      type: "agent",
      name: attachment.name,
      source: {
        value: attachment.content,
        start: attachment.start,
        end: attachment.end,
      },
    } satisfies PromptRequestPart
  })

  const used = new Set(files.map((part) => part.url))
  const mcp = input.context
    .filter((item) => item.type === "mcp")
    .map((item) => item.name)

  const context = input.context.flatMap((item) => {
    if (item.type === "mcp") return []

    if (item.type === "goal") {
      return [
        {
          id: Identifier.ascending("part"),
          type: "text",
          text: buildGoalContextText(item.text),
          synthetic: true,
        } satisfies PromptRequestPart,
      ]
    }

    if (item.type === "vulnerability") {
      return [
        {
          id: Identifier.ascending("part"),
          type: "text",
          text: buildVulnContextText(item.vulnerability),
          synthetic: true,
        } satisfies PromptRequestPart,
      ]
    }

    const path = absolute(input.sessionDirectory, item.path)
    const url = `file://${encodeFilePath(path)}${fileQuery(item.selection)}`
    const comment = item.comment?.trim()
    if (!comment && used.has(url)) return []
    used.add(url)

    const filePart = {
      id: Identifier.ascending("part"),
      type: "file",
      mime: "text/plain",
      url,
      filename: getFilename(item.path),
    } satisfies PromptRequestPart

    if (!comment) return [filePart]

    return [
      {
        id: Identifier.ascending("part"),
        type: "text",
        text: commentNote(item.path, item.selection, comment),
        synthetic: true,
      } satisfies PromptRequestPart,
      filePart,
    ]
  })

  const mcpContext =
    mcp.length === 0
      ? []
      : [
          {
            id: Identifier.ascending("part"),
            type: "text",
            text: buildMcpContextText(mcp),
            synthetic: true,
          } satisfies PromptRequestPart,
        ]

  const images = input.images.map((attachment) => {
    return {
      id: Identifier.ascending("part"),
      type: "file",
      mime: attachment.mime,
      url: attachment.dataUrl,
      filename: attachment.filename,
    } satisfies PromptRequestPart
  })

  requestParts.push(...files, ...mcpContext, ...context, ...agents, ...images)

  return {
    requestParts,
    optimisticParts: requestParts.map((part) => toOptimisticPart(part, input.sessionID, input.messageID)),
  }
}
