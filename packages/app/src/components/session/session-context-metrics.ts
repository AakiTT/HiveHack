import type { AssistantMessage, Message } from "@hivehack-io/sdk/v2/client"
import type { ModelPricing } from "@/context/models"

type Provider = {
  id: string
  name?: string
  models: Record<string, Model | undefined>
}

type Model = {
  name?: string
  limit: {
    context: number
  }
}

type Context = {
  message: AssistantMessage
  provider?: Provider
  model?: Model
  providerLabel: string
  modelLabel: string
  limit: number | undefined
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  total: number
  usage: number | null
}

type Metrics = {
  totalCost: number
  context: Context | undefined
}

const tokenTotal = (msg: AssistantMessage) => {
  return msg.tokens.input + msg.tokens.output + msg.tokens.reasoning + msg.tokens.cache.read + msg.tokens.cache.write
}

const lastAssistantWithTokens = (messages: Message[]) => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg.role !== "assistant") continue
    if (tokenTotal(msg) <= 0) continue
    return msg
  }
}

type PricingLookup = (key: { providerID: string; modelID: string }) => ModelPricing | undefined

const computeCustomCost = (msg: AssistantMessage, pricing: ModelPricing) => {
  const inputCost = (msg.tokens.input + msg.tokens.cache.read + msg.tokens.cache.write) * pricing.input / 1_000_000
  const outputCost = (msg.tokens.output + msg.tokens.reasoning) * pricing.output / 1_000_000
  return inputCost + outputCost
}

const build = (messages: Message[] = [], providers: Provider[] = [], pricingLookup?: PricingLookup): Metrics => {
  let totalCost = messages.reduce((sum, msg) => sum + (msg.role === "assistant" ? msg.cost : 0), 0)

  if (totalCost === 0 && pricingLookup) {
    totalCost = messages.reduce((sum, msg) => {
      if (msg.role !== "assistant") return sum
      const p = pricingLookup({ providerID: msg.providerID, modelID: msg.modelID })
      if (!p) return sum
      return sum + computeCustomCost(msg, p)
    }, 0)
  }

  const message = lastAssistantWithTokens(messages)
  if (!message) return { totalCost, context: undefined }

  const provider = providers.find((item) => item.id === message.providerID)
  const model = provider?.models[message.modelID]
  const limit = model?.limit.context
  const total = tokenTotal(message)

  return {
    totalCost,
    context: {
      message,
      provider,
      model,
      providerLabel: provider?.name ?? message.providerID,
      modelLabel: model?.name ?? message.modelID,
      limit,
      input: message.tokens.input,
      output: message.tokens.output,
      reasoning: message.tokens.reasoning,
      cacheRead: message.tokens.cache.read,
      cacheWrite: message.tokens.cache.write,
      total,
      usage: limit ? Math.round((total / limit) * 100) : null,
    },
  }
}

export function getSessionContextMetrics(messages: Message[] = [], providers: Provider[] = [], pricingLookup?: PricingLookup) {
  return build(messages, providers, pricingLookup)
}
