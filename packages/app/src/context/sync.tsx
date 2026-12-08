import { batch, createMemo } from "solid-js"
import { createStore, produce, reconcile } from "solid-js/store"
import { Binary } from "@hivehack-io/util/binary"
import { retry } from "@hivehack-io/util/retry"
import { createSimpleContext } from "@hivehack-io/ui/context"
import { useGlobalSync } from "./global-sync"
import { messageCmp, messageFind, messageIndex } from "./global-sync/message-order"
import { useSDK } from "./sdk"
import type { Message, Part, Todo } from "@hivehack-io/sdk/v2/client"

function sortParts(parts: Part[]) {
  return parts.filter((part) => !!part?.id).sort((a, b) => cmp(a.id, b.id))
}

function runInflight(map: Map<string, Promise<void>>, key: string, task: () => Promise<void>) {
  const pending = map.get(key)
  if (pending) return pending
  const promise = task().finally(() => {
    map.delete(key)
  })
  map.set(key, promise)
  return promise
}

const keyFor = (directory: string, id: string) => `${directory}\n${id}`

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

type OptimisticStore = {
  message: Record<string, Message[] | undefined>
  part: Record<string, Part[] | undefined>
}

type OptimisticAddInput = {
  sessionID: string
  message: Message
  parts: Part[]
}

type OptimisticRemoveInput = {
  sessionID: string
  messageID: string
}

export function applyOptimisticAdd(draft: OptimisticStore, input: OptimisticAddInput) {
  const messages = draft.message[input.sessionID]
  if (!messages) {
    draft.message[input.sessionID] = [input.message]
  }
  if (messages) {
    messages.splice(messageIndex(messages, input.message), 0, input.message)
  }
  draft.part[input.message.id] = sortParts(input.parts)
}

export function applyOptimisticRemove(draft: OptimisticStore, input: OptimisticRemoveInput) {
  const messages = draft.message[input.sessionID]
  if (messages) {
    const at = messageFind(messages, input.messageID)
    if (at >= 0) messages.splice(at, 1)
  }
  delete draft.part[input.messageID]
}

function setOptimisticAdd(setStore: (...args: unknown[]) => void, input: OptimisticAddInput) {
  setStore("message", input.sessionID, (messages: Message[] | undefined) => {
    if (!messages) return [input.message]
    const next = [...messages]
    next.splice(messageIndex(messages, input.message), 0, input.message)
    return next
  })
  setStore("part", input.message.id, sortParts(input.parts))
}

function setOptimisticRemove(setStore: (...args: unknown[]) => void, input: OptimisticRemoveInput) {
  setStore("message", input.sessionID, (messages: Message[] | undefined) => {
    if (!messages) return messages
    const at = messageFind(messages, input.messageID)
    if (at < 0) return messages
    const next = [...messages]
    next.splice(at, 1)
    return next
  })
  setStore("part", (part: Record<string, Part[] | undefined>) => {
    if (!(input.messageID in part)) return part
    const next = { ...part }
    delete next[input.messageID]
    return next
  })
}

export const { use: useSync, provider: SyncProvider } = createSimpleContext({
  name: "Sync",
  init: () => {
    const globalSync = useGlobalSync()
    const sdk = useSDK()

    type Child = ReturnType<(typeof globalSync)["child"]>
    type Setter = Child[1]

    const current = createMemo(() => globalSync.child(sdk.directory))
    const target = (directory?: string) => {
      if (!directory || directory === sdk.directory) return current()
      return globalSync.child(directory)
    }
    const absolute = (path: string) => (current()[0].path.directory + "/" + path).replace("//", "/")
    const messagePageSize = 400
    // Opening a task used to block the first paint on the full 400-message
    // page. That page can reach tens of MB because tool parts carry whole
    // file bodies (the `edit` tool stores the complete old/new content), so a
    // long session took seconds before anything appeared. Paint the newest
    // slice first and fill the rest of the page in the background instead.
    const messageFirstPage = 60
    const inflight = new Map<string, Promise<void>>()
    const inflightDiff = new Map<string, Promise<void>>()
    const inflightTodo = new Map<string, Promise<void>>()
    const inflightVuln = new Map<string, Promise<void>>()
    const inflightBlackboard = new Map<string, Promise<void>>()
    const inflightBlackboardRelation = new Map<string, Promise<void>>()
    const inflightReq = new Map<string, Promise<void>>()
    const inflightWebCred = new Map<string, Promise<void>>()
    const inflightWebRole = new Map<string, Promise<void>>()
    const inflightWebObj = new Map<string, Promise<void>>()
    const inflightWebFunc = new Map<string, Promise<void>>()
    const inflightWebSens = new Map<string, Promise<void>>()
    const inflightWebSubd = new Map<string, Promise<void>>()
    const [meta, setMeta] = createStore({
      limit: {} as Record<string, number>,
      complete: {} as Record<string, boolean>,
      loading: {} as Record<string, boolean>,
      // True while the post-paint background fill is running. The timeline
      // hides its "load earlier" affordance during this window because the
      // older slice is already on its way in automatically.
      filling: {} as Record<string, boolean>,
    })

    const getSession = (sessionID: string) => {
      const store = current()[0]
      const match = Binary.search(store.session, sessionID, (s) => s.id)
      if (match.found) return store.session[match.index]
      return undefined
    }

    const limitFor = (count: number) => {
      if (count <= messagePageSize) return messagePageSize
      return Math.ceil(count / messagePageSize) * messagePageSize
    }

    const fetchMessages = async (input: { client: typeof sdk.client; sessionID: string; limit: number }) => {
      const messages = await retry(() =>
        input.client.session.messages({ sessionID: input.sessionID, limit: input.limit }),
      )
      const items = (messages.data ?? []).filter((x) => !!x?.info?.id)
      const session = items
        .map((x) => x.info)
        .filter((m) => !!m?.id)
        .sort(messageCmp)
      const part = items.map((message) => ({ id: message.info.id, part: sortParts(message.parts) }))
      return {
        session,
        part,
        complete: session.length < input.limit,
      }
    }

    const loadMessages = async (input: {
      directory: string
      client: typeof sdk.client
      setStore: Setter
      sessionID: string
      limit: number
    }) => {
      const key = keyFor(input.directory, input.sessionID)
      if (meta.loading[key]) return

      setMeta("loading", key, true)
      await fetchMessages(input)
        .then((next) => {
          batch(() => {
            input.setStore("message", input.sessionID, reconcile(next.session, { key: "id" }))
            for (const message of next.part) {
              input.setStore("part", message.id, reconcile(message.part, { key: "id" }))
            }
            setMeta("limit", key, input.limit)
            setMeta("complete", key, next.complete)
          })
        })
        .finally(() => {
          setMeta("loading", key, false)
        })
    }

    // Pages the remainder of the initial window in *after* the newest slice
    // has painted, so opening a task shows content immediately. Runs on idle
    // so it never competes with the first render or user interaction.
    const fillMessages = (input: {
      directory: string
      client: typeof sdk.client
      setStore: Setter
      sessionID: string
      limit: number
    }) => {
      const key = keyFor(input.directory, input.sessionID)
      const run = () => {
        const loaded = meta.limit[key] ?? 0
        // `history.loadMore` may have pulled a larger window while we were
        // idle; never shrink the window the user already has.
        const limit = Math.max(input.limit, loaded)
        if (meta.loading[key] || limit <= loaded) return
        setMeta("filling", key, true)
        void loadMessages({ ...input, limit }).finally(() => setMeta("filling", key, false))
      }
      if (window.requestIdleCallback) window.requestIdleCallback(() => run(), { timeout: 2000 })
      else window.setTimeout(run, 0)
    }

    return {
      get data() {
        return current()[0]
      },
      get set(): Setter {
        return current()[1]
      },
      get status() {
        return current()[0].status
      },
      get ready() {
        return current()[0].status !== "loading"
      },
      get project() {
        const store = current()[0]
        const match = Binary.search(globalSync.data.project, store.project, (p) => p.id)
        if (match.found) return globalSync.data.project[match.index]
        return undefined
      },
      session: {
        get: getSession,
        optimistic: {
          add(input: { directory?: string; sessionID: string; message: Message; parts: Part[] }) {
            const [, setStore] = target(input.directory)
            setOptimisticAdd(setStore as (...args: unknown[]) => void, input)
          },
          remove(input: { directory?: string; sessionID: string; messageID: string }) {
            const [, setStore] = target(input.directory)
            setOptimisticRemove(setStore as (...args: unknown[]) => void, input)
          },
        },
        addOptimisticMessage(input: {
          sessionID: string
          messageID: string
          parts: Part[]
          agent: string
          model: { providerID: string; modelID: string }
        }) {
          const message: Message = {
            id: input.messageID,
            sessionID: input.sessionID,
            role: "user",
            time: { created: Date.now() },
            agent: input.agent,
            model: input.model,
          }
          const [, setStore] = target()
          setOptimisticAdd(setStore as (...args: unknown[]) => void, {
            sessionID: input.sessionID,
            message,
            parts: input.parts,
          })
        },
        async sync(sessionID: string) {
          const directory = sdk.directory
          const client = sdk.client
          const [store, setStore] = globalSync.child(directory)
          const key = keyFor(directory, sessionID)
          const hasSession = (() => {
            const match = Binary.search(store.session, sessionID, (s) => s.id)
            return match.found
          })()

          const hasMessages = store.message[sessionID] !== undefined
          const hydrated = meta.limit[key] !== undefined
          if (hasSession && hasMessages && hydrated) return

          const count = store.message[sessionID]?.length ?? 0
          const fullLimit = hydrated ? (meta.limit[key] ?? messagePageSize) : limitFor(count)
          const initial = !hydrated
          const limit = initial ? Math.min(messageFirstPage, fullLimit) : fullLimit

          const sessionReq = hasSession
            ? Promise.resolve()
            : retry(() => client.session.get({ sessionID })).then((session) => {
                const data = session.data
                if (!data) return
                setStore(
                  "session",
                  produce((draft) => {
                    const match = Binary.search(draft, sessionID, (s) => s.id)
                    if (match.found) {
                      draft[match.index] = data
                      return
                    }
                    draft.splice(match.index, 0, data)
                  }),
                )
              })

          const messagesReq =
            hasMessages && hydrated
              ? Promise.resolve()
              : loadMessages({
                  directory,
                  client,
                  setStore,
                  sessionID,
                  limit,
                })

          return runInflight(inflight, key, () =>
            Promise.all([sessionReq, messagesReq]).then(() => {
              if (!initial) return
              if (meta.complete[key]) return
              fillMessages({ directory, client, setStore, sessionID, limit: fullLimit })
            }),
          )
        },
        async diff(sessionID: string) {
          const directory = sdk.directory
          const client = sdk.client
          const [store, setStore] = globalSync.child(directory)
          if (store.session_diff[sessionID] !== undefined) return

          const key = keyFor(directory, sessionID)
          return runInflight(inflightDiff, key, () =>
            retry(() => client.session.diff({ sessionID })).then((diff) => {
              setStore("session_diff", sessionID, reconcile(diff.data ?? [], { key: "file" }))
            }),
          )
        },
        async todo(sessionID: string) {
          const directory = sdk.directory
          const client = sdk.client
          const [store, setStore] = globalSync.child(directory)
          if (store.todo[sessionID] !== undefined) return

          const key = keyFor(directory, sessionID)
          return runInflight(inflightTodo, key, () =>
            retry(() => client.session.todo({ sessionID })).then((todo) => {
              setStore("todo", sessionID, reconcile(todo.data ?? []))
            }),
          )
        },
        async vulnerability(sessionID: string) {
          const directory = sdk.directory
          const client = sdk.client
          const [store, setStore] = globalSync.child(directory)
          if (store.vulnerability[sessionID] !== undefined) return

          const key = keyFor(directory, sessionID)
          return runInflight(inflightVuln, key, () =>
            retry(() => client.session.vulnerability({ sessionID })).then((result) => {
              setStore("vulnerability", sessionID, reconcile(result.data ?? [], { key: "id" }))
            }),
          )
        },
        async blackboard(sessionID: string) {
          const directory = sdk.directory
          const client = sdk.client
          const [store, setStore] = globalSync.child(directory)
          if (store.blackboard[sessionID] !== undefined) return

          const key = keyFor(directory, sessionID)
          return runInflight(inflightBlackboard, key, () =>
            retry(() => client.session.blackboard({ sessionID })).then((result) => {
              setStore("blackboard", sessionID, reconcile(result.data ?? [], { key: "id" }))
            }),
          )
        },
        async blackboardRelation(sessionID: string) {
          const directory = sdk.directory
          const client = sdk.client
          const [store, setStore] = globalSync.child(directory)
          if (store.blackboard_relation[sessionID] !== undefined) return

          const key = keyFor(directory, sessionID)
          return runInflight(inflightBlackboardRelation, key, () =>
            retry(() => client.session.blackboardRelations({ sessionID })).then((result) => {
              setStore("blackboard_relation", sessionID, reconcile(result.data ?? [], { key: "id" }))
            }),
          )
        },
        async request(sessionID: string) {
          const directory = sdk.directory
          const client = sdk.client
          const [store, setStore] = globalSync.child(directory)
          if (store.request[sessionID] !== undefined) return

          const key = keyFor(directory, sessionID)
          return runInflight(inflightReq, key, () =>
            retry(() => client.session.request({ sessionID })).then((result) => {
              setStore("request", sessionID, reconcile((result.data ?? []) as Record<string, unknown>[], { key: "id" }))
            }),
          )
        },
        async webCredentials(sessionID: string) {
          const directory = sdk.directory
          const client = sdk.client
          const [store, setStore] = globalSync.child(directory)
          if (store.web_credential[sessionID] !== undefined) return

          const key = keyFor(directory, sessionID)
          return runInflight(inflightWebCred, key, () =>
            retry(() => client.session.webCredentials({ sessionID })).then((result) => {
              setStore(
                "web_credential",
                sessionID,
                reconcile((result.data ?? []) as Record<string, unknown>[], { key: "id" }),
              )
            }),
          )
        },
        async webRoles(sessionID: string) {
          const directory = sdk.directory
          const client = sdk.client
          const [store, setStore] = globalSync.child(directory)
          if (store.web_role[sessionID] !== undefined) return

          const key = keyFor(directory, sessionID)
          return runInflight(inflightWebRole, key, () =>
            retry(() => client.session.webRoles({ sessionID })).then((result) => {
              setStore(
                "web_role",
                sessionID,
                reconcile((result.data ?? []) as Record<string, unknown>[], { key: "id" }),
              )
            }),
          )
        },
        async webObjects(sessionID: string) {
          const directory = sdk.directory
          const client = sdk.client
          const [store, setStore] = globalSync.child(directory)
          if (store.web_object[sessionID] !== undefined) return

          const key = keyFor(directory, sessionID)
          return runInflight(inflightWebObj, key, () =>
            retry(() => client.session.webObjects({ sessionID })).then((result) => {
              setStore(
                "web_object",
                sessionID,
                reconcile((result.data ?? []) as Record<string, unknown>[], { key: "id" }),
              )
            }),
          )
        },
        async webFunctions(sessionID: string) {
          const directory = sdk.directory
          const client = sdk.client
          const [store, setStore] = globalSync.child(directory)
          if (store.web_function[sessionID] !== undefined) return

          const key = keyFor(directory, sessionID)
          return runInflight(inflightWebFunc, key, () =>
            retry(() => client.session.webFunctions({ sessionID })).then((result) => {
              setStore(
                "web_function",
                sessionID,
                reconcile((result.data ?? []) as Record<string, unknown>[], { key: "id" }),
              )
            }),
          )
        },
        async webSensitives(sessionID: string) {
          const directory = sdk.directory
          const client = sdk.client
          const [store, setStore] = globalSync.child(directory)
          if (store.web_sensitive[sessionID] !== undefined) return

          const key = keyFor(directory, sessionID)
          return runInflight(inflightWebSens, key, () =>
            retry(() => client.session.webSensitives({ sessionID })).then((result) => {
              setStore(
                "web_sensitive",
                sessionID,
                reconcile((result.data ?? []) as Record<string, unknown>[], { key: "id" }),
              )
            }),
          )
        },
        async webSubdomains(sessionID: string) {
          const directory = sdk.directory
          const client = sdk.client
          const [store, setStore] = globalSync.child(directory)
          if (store.web_subdomain[sessionID] !== undefined) return

          const key = keyFor(directory, sessionID)
          return runInflight(inflightWebSubd, key, () =>
            retry(() => client.session.webSubdomains({ sessionID })).then((result) => {
              setStore(
                "web_subdomain",
                sessionID,
                reconcile((result.data ?? []) as Record<string, unknown>[], { key: "id" }),
              )
            }),
          )
        },
        history: {
          more(sessionID: string) {
            const store = current()[0]
            const key = keyFor(sdk.directory, sessionID)
            if (meta.filling[key]) return false
            if (store.message[sessionID] === undefined) return false
            if (meta.limit[key] === undefined) return false
            if (meta.complete[key]) return false
            return true
          },
          loading(sessionID: string) {
            const key = keyFor(sdk.directory, sessionID)
            return meta.loading[key] ?? false
          },
          async loadMore(sessionID: string, count = messagePageSize) {
            const directory = sdk.directory
            const client = sdk.client
            const [, setStore] = globalSync.child(directory)
            const key = keyFor(directory, sessionID)
            if (meta.loading[key]) return
            if (meta.complete[key]) return

            const currentLimit = meta.limit[key] ?? messagePageSize
            await loadMessages({
              directory,
              client,
              setStore,
              sessionID,
              limit: currentLimit + count,
            })
          },
        },
        fetch: async (count = 10) => {
          const directory = sdk.directory
          const client = sdk.client
          const [store, setStore] = globalSync.child(directory)
          setStore("limit", (x) => x + count)
          await client.session.list().then((x) => {
            const sessions = (x.data ?? [])
              .filter((s) => !!s?.id)
              .sort((a, b) => cmp(a.id, b.id))
              .slice(0, store.limit)
            setStore("session", reconcile(sessions, { key: "id" }))
          })
        },
        more: createMemo(() => current()[0].session.length >= current()[0].limit),
        updateTodo: async (sessionID: string, todos: Todo[]) => {
          const directory = sdk.directory
          const client = sdk.client
          const [, setStore] = globalSync.child(directory)
          const cleanTodos = todos.map((t) => ({
            content: t.content,
            status: t.status,
            priority: t.priority,
          }))
          setStore("todo", sessionID, reconcile(cleanTodos))
          await client.session.todoUpdate({ sessionID, todos: cleanTodos })
        },
        archive: async (sessionID: string) => {
          const directory = sdk.directory
          const client = sdk.client
          const [, setStore] = globalSync.child(directory)
          await client.session.update({ sessionID, time: { archived: Date.now() } })
          setStore(
            produce((draft) => {
              const match = Binary.search(draft.session, sessionID, (s) => s.id)
              if (match.found) draft.session.splice(match.index, 1)
            }),
          )
        },
      },
      absolute,
      get directory() {
        return current()[0].path.directory
      },
    }
  },
})
