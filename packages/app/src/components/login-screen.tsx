import { createSignal } from "solid-js"
import { Show } from "solid-js"
import { Button } from "@hivehack-io/ui/button"
import { Logo } from "@hivehack-io/ui/logo"
import { useServer, ServerConnection } from "@/context/server"
import { basicAuth } from "@/utils/server"

export function LoginScreen() {
  const server = useServer()

  const [username, setUsername] = createSignal("hivehack")
  const [password, setPassword] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal("")

  const handleLogin = async () => {
    if (!password()) return
    setBusy(true)
    setError("")
    try {
      const res = await fetch(`${server.url}/global/health`, {
        headers: { Authorization: basicAuth(username(), password()) },
      })
      if (res.status === 401) {
        setError("用户名或密码错误")
        setBusy(false)
        return
      }
      if (!res.ok) {
        setError("连接失败")
        setBusy(false)
        return
      }
      // Credentials work — persist them in the server connection
      const conn = server.current
      if (conn) {
        server.add({
          ...conn,
          http: { ...conn.http, username: username(), password: password() },
        })
      }
    } catch {
      setError("网络错误")
    } finally {
      setBusy(false)
    }
  }

  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation()
    if (e.key !== "Enter" || e.isComposing) return
    e.preventDefault()
    handleLogin()
  }

  return (
    <div class="flex flex-col items-center justify-center min-h-screen px-4 bg-surface-panel">
      <div class="w-full max-w-sm flex flex-col items-center">
        <Logo class="w-48 opacity-20" />
        <p class="text-14-medium text-text-strong mt-6">需要登录</p>
        <p class="text-12-regular text-text-weak mt-1">此服务器已开启密码保护，请输入凭据</p>

        <div class="w-full mt-6 flex flex-col gap-3">
          <input
            type="text"
            placeholder="用户名"
            value={username()}
            onInput={(e) => setUsername(e.currentTarget.value)}
            onKeyDown={onKeyDown}
            class="w-full px-3 py-2 text-[13px] bg-surface-inset-base border border-border-base rounded-lg outline-none focus:border-border-strong text-text-strong"
          />
          <input
            type="password"
            placeholder="密码"
            value={password()}
            onInput={(e) => setPassword(e.currentTarget.value)}
            onKeyDown={onKeyDown}
            autofocus
            class="w-full px-3 py-2 text-[13px] bg-surface-inset-base border border-border-base rounded-lg outline-none focus:border-border-strong text-text-strong"
          />
          <Button
            class="w-full justify-center"
            disabled={!password() || busy()}
            onClick={handleLogin}
          >
            {busy() ? "登录中..." : "登录"}
          </Button>
          <Show when={error()}>
            <p class="text-12-regular text-text-critical-base text-center">{error()}</p>
          </Show>
        </div>
      </div>
    </div>
  )
}
