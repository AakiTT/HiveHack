import { Button } from "@hivehack-io/ui/button"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { Dialog } from "@hivehack-io/ui/dialog"
import { TextField } from "@hivehack-io/ui/text-field"
import { showToast } from "@hivehack-io/ui/toast"
import { createMemo } from "solid-js"
import { createStore } from "solid-js/store"
import { useGlobalSDK } from "@/context/global-sdk"
import { useServer } from "@/context/server"
import { basicAuth } from "@/utils/server"

interface DialogCreateProjectProps {
  onCreated?: (directory: string, name: string) => void
}

export function DialogCreateProject(props: DialogCreateProjectProps) {
  const dialog = useDialog()
  const sdk = useGlobalSDK()
  const server = useServer()

  const [store, setStore] = createStore({
    name: "",
    directory: "",
    submitting: false,
    error: "",
  })

  const trimmed = createMemo(() => store.name.trim())
  const valid = createMemo(() => {
    const v = trimmed()
    if (!v) return false
    if (/[\\/:*?"<>|]/.test(v)) return false
    return true
  })

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault()
    if (!valid() || store.submitting) return

    setStore({ submitting: true, error: "" })

    const conn = server.current
    if (!conn) {
      setStore({ submitting: false, error: "未连接服务" })
      return
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    }
    if (conn.http.password) {
      headers.Authorization = basicAuth(conn.http.username ?? "hivehack", conn.http.password)
    }

    const url = sdk.url.replace(/\/+$/, "") + "/project/create"

    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ name: trimmed(), ...(store.directory.trim() ? { directory: store.directory.trim() } : {}) }),
      })

      const data = (await res.json().catch(() => null)) as
        | { directory: string; name: string }
        | { errors?: Array<{ message?: string }> }
        | null

      if (!res.ok) {
        const message =
          (data && "errors" in data && data.errors?.[0]?.message) ||
          (res.status === 400 ? "项目名不合法或已存在" : `请求失败 (${res.status})`)
        setStore({ submitting: false, error: message })
        return
      }

      if (!data || !("directory" in data)) {
        setStore({ submitting: false, error: "服务返回数据异常" })
        return
      }

      props.onCreated?.(data.directory, data.name)
      dialog.close()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      showToast({ variant: "error", title: "创建项目失败", description: message })
      setStore({ submitting: false, error: message })
    }
  }

  return (
    <Dialog title="新建项目" class="w-full max-w-[420px] mx-auto">
      <form onSubmit={handleSubmit} class="flex flex-col gap-5 p-6 pt-0">
        <div class="flex flex-col gap-2">
          <TextField
            autofocus
            type="text"
            label="项目名称"
            placeholder="例如：内网测试"
            value={store.name}
            onChange={(v) => setStore({ name: v, error: "" })}
          />
          <TextField
            type="text"
            label="指定文件夹（可选）"
            placeholder="留空则自动在 projects/ 下创建"
            value={store.directory}
            onChange={(v) => setStore({ directory: v, error: "" })}
          />
          <p class="text-12-regular text-text-weak">
            {store.directory.trim()
              ? <>项目将使用指定路径：<code class="font-mono">{store.directory.trim()}</code></>
              : <>留空时将在 <code class="font-mono">projects/</code> 下自动创建。</>}
          </p>
          {store.error ? (
            <p class="text-12-regular text-text-critical">{store.error}</p>
          ) : null}
        </div>

        <div class="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="large" onClick={() => dialog.close()}>
            取消
          </Button>
          <Button type="submit" variant="primary" size="large" disabled={!valid() || store.submitting}>
            {store.submitting ? "创建中…" : "创建"}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
