import { createSignal, For, Show } from "solid-js"
import { Dialog } from "@hivehack-io/ui/dialog"
import { Button } from "@hivehack-io/ui/button"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { showToast } from "@hivehack-io/ui/toast"
import { useGlobalSDK } from "@/context/global-sdk"
import { useServer } from "@/context/server"
import { basicAuth } from "@/utils/server"

type Entry = {
  method: string
  url: string
  host: string
  status: number
  contentType: string
  size: number
}

type Result = {
  total: number
  filtered: number
  imported: number
  duplicates: number
  invalid: number
  hosts: Record<string, number>
  preview: Entry[]
  sessionID: string
  errors: string[]
  dryRun: boolean
}

const field =
  "w-full rounded-md border border-border-base bg-surface-base px-2 py-1.5 text-[12.5px] text-text-strong focus:border-border-strong outline-none"

export function DialogImportHar(props: { onImported?: () => void }) {
  const dialog = useDialog()
  const sdk = useGlobalSDK()
  const server = useServer()
  const apiBase = () => sdk.url.replace(/\/+$/, "")
  const headers = (extra: Record<string, string> = {}) => {
    const conn = server.current
    const h: Record<string, string> = { Accept: "application/json", ...extra }
    if (conn?.http.password) h.Authorization = basicAuth(conn.http.username ?? "hivehack", conn.http.password)
    return h
  }

  let picker: HTMLInputElement | undefined
  const [name, setName] = createSignal("")
  const [text, setText] = createSignal("")
  const [host, setHost] = createSignal("")
  const [include, setInclude] = createSignal("")
  const [role, setRole] = createSignal("")
  const [sessionID, setSessionID] = createSignal("")
  const [limit, setLimit] = createSignal(500)
  const [assets, setAssets] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [dragging, setDragging] = createSignal(false)
  const [error, setError] = createSignal("")
  const [result, setResult] = createSignal<Result | null>(null)

  const pick = async (file: File | undefined) => {
    if (!file) return
    setName(file.name)
    setText(await file.text())
    setResult(null)
    setError("")
  }

  const submit = async (dryRun: boolean) => {
    if (!text()) {
      setError("请先选择 HAR 文件")
      return
    }
    setBusy(true)
    setError("")
    try {
      const r = await fetch(`${apiBase()}/proxy/har/import`, {
        method: "POST",
        headers: headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          har: text(),
          host: host().trim() || undefined,
          include: include().trim() || undefined,
          role: role().trim() || undefined,
          sessionID: sessionID().trim() || undefined,
          limit: limit(),
          assets: assets(),
          preview: 10,
          dryRun,
        }),
      })
      if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 200)}`)
      const out = (await r.json()) as Result
      setResult(out)
      if (!dryRun) {
        showToast({
          title: `已导入 ${out.imported} 条 HAR 流量`,
          description: `会话 ${out.sessionID}${out.errors.length ? ` · ${out.errors.length} 条失败` : ""}`,
        })
        props.onImported?.()
      }
    } catch (e) {
      const message = String(e)
      setError(message)
      showToast({ variant: "error", title: "HAR 导入失败", description: message })
    } finally {
      setBusy(false)
    }
  }

  const ratio = () => {
    const r = result()
    return r && r.filtered > 0 ? Math.min(100, Math.round((r.imported / r.filtered) * 100)) : 0
  }

  return (
    <Dialog
      title="导入 HAR 流量"
      description="把浏览器 DevTools / Burp / Caido 导出的 HAR 转成会话内已采集流量，供规则扫描、治理式重放与批量分析使用。"
      size="large"
    >
      <div class="flex flex-col gap-3 p-3 min-w-[520px] max-w-[720px] max-h-[76vh] overflow-y-auto">
        <div
          classList={{
            "flex flex-col items-center justify-center gap-1 rounded-lg border border-dashed px-4 py-5 text-center cursor-pointer transition-colors": true,
            "border-surface-brand-base bg-surface-raised-base": dragging(),
            "border-border-base bg-surface-base hover:bg-surface-base-hover": !dragging(),
          }}
          onClick={() => picker?.click()}
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragging(false)
            void pick(e.dataTransfer?.files?.[0])
          }}
        >
          <input
            ref={picker}
            type="file"
            accept=".har,.json,application/json"
            class="hidden"
            onChange={(e) => void pick(e.currentTarget.files?.[0])}
          />
          <div class="text-[13px] font-medium text-text-strong">
            {name() || "点击选择或拖入 .har 文件"}
          </div>
          <div class="text-[11.5px] text-text-weak">
            {name() ? `已读取 ${(text().length / 1024).toFixed(1)} KB，可重新选择` : "仅本地读取，文件内容只提交给本机 HiveHack 服务"}
          </div>
        </div>

        <div class="grid grid-cols-2 gap-2">
          <label class="flex flex-col gap-1">
            <span class="text-[11.5px] text-text-weak">主机过滤（子串）</span>
            <input class={field} value={host()} onInput={(e) => setHost(e.currentTarget.value)} placeholder="api.target.com" />
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-[11.5px] text-text-weak">URL 过滤（子串）</span>
            <input class={field} value={include()} onInput={(e) => setInclude(e.currentTarget.value)} placeholder="/api/v2/" />
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-[11.5px] text-text-weak">身份标签 role（可选）</span>
            <input class={field} value={role()} onInput={(e) => setRole(e.currentTarget.value)} placeholder="admin / user / anonymous" />
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-[11.5px] text-text-weak">目标会话 ID（可选，留空自动新建）</span>
            <input class={field} value={sessionID()} onInput={(e) => setSessionID(e.currentTarget.value)} placeholder="ses_..." />
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-[11.5px] text-text-weak">最多导入条数（上限 5000）</span>
            <input
              type="number"
              min="1"
              max="5000"
              class={field}
              value={limit()}
              onInput={(e) => setLimit(Number(e.currentTarget.value) || 500)}
            />
          </label>
          <label class="flex items-center gap-2 self-end pb-2 text-[12.5px] text-text-strong cursor-pointer">
            <input type="checkbox" checked={assets()} onChange={(e) => setAssets(e.currentTarget.checked)} />
            包含静态资源（css / 图片 / 字体 / 媒体）
          </label>
        </div>
        <div class="text-[11.5px] text-text-weak">
          默认跳过静态噪声，但始终保留 JS 文件（前端 bundle 常含密钥、接口与有漏洞的库）。
        </div>

        <Show when={error()}>
          <div class="rounded-md border border-border-weak-base bg-surface-raised-base px-2 py-1.5 text-[12px] text-text-weak break-all">
            {error()}
          </div>
        </Show>

        <Show when={result()}>
          {(r) => (
            <div class="flex flex-col gap-2 rounded-md border border-border-weak-base bg-surface-raised-base p-3">
              <div class="flex items-center justify-between">
                <span class="text-[13px] font-medium text-text-strong">
                  {r().dryRun ? "预览结果（未写入任何数据）" : "导入完成"}
                </span>
                <span class="text-[11.5px] text-text-weak">会话 {r().sessionID || "（新建）"}</span>
              </div>
              <div class="text-[12px] text-text-weak">
                总条目 {r().total} · 过滤后 {r().filtered} · {r().dryRun ? "预计导入" : "已导入"} {r().dryRun ? r().filtered : r().imported} · 重复 {r().duplicates} · 无效 {r().invalid} · 错误 {r().errors.length}
              </div>
              <Show when={!r().dryRun}>
                <div class="h-1.5 w-full overflow-hidden rounded-full bg-surface-base">
                  <div class="h-full bg-icon-success-base" style={{ width: `${ratio()}%` }} />
                </div>
              </Show>
              <div class="flex flex-wrap gap-1">
                <For each={Object.entries(r().hosts)}>
                  {([h, n]) => (
                    <span class="rounded border border-border-weak-base px-1.5 py-0.5 text-[11px] text-text-weak">
                      {h} · {n}
                    </span>
                  )}
                </For>
              </div>
              <div class="max-h-[150px] overflow-y-auto rounded border border-border-weak-base">
                <For each={r().preview}>
                  {(e) => (
                    <div class="flex items-center gap-2 border-b border-border-weak-base px-2 py-1 text-[11.5px] last:border-b-0">
                      <span class="w-12 shrink-0 text-text-strong">{e.method}</span>
                      <span class="w-9 shrink-0 text-text-weak">{e.status}</span>
                      <span class="min-w-0 flex-1 truncate text-text-weak" title={e.url}>
                        {e.url}
                      </span>
                    </div>
                  )}
                </For>
              </div>
              <Show when={r().errors.length}>
                <div class="text-[11.5px] text-text-weak break-all">{r().errors.slice(0, 3).join(" | ")}</div>
              </Show>
            </div>
          )}
        </Show>

        <div class="flex items-center justify-between gap-2 pt-1">
          <div class="text-[11.5px] text-text-weak">先用「仅预览」确认范围，再执行导入。</div>
          <div class="flex gap-2">
            <Button variant="ghost" onClick={() => dialog.close()}>
              关闭
            </Button>
            <Button variant="secondary" disabled={!text() || busy()} onClick={() => void submit(true)}>
              {busy() ? "处理中…" : "仅预览"}
            </Button>
            <Button variant="primary" disabled={!text() || busy()} onClick={() => void submit(false)}>
              导入流量
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  )
}
