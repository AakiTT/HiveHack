import { Dialog } from "@hivehack-io/ui/dialog"
import { FileIcon } from "@hivehack-io/ui/file-icon"
import { List } from "@hivehack-io/ui/list"
import { getDirectory, getFilename } from "@hivehack-io/util/path"
import { createMemo } from "solid-js"
import { useFile } from "@/context/file"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { useParams } from "@solidjs/router"
import { useDialog } from "@hivehack-io/ui/context/dialog"

type Entry = {
  id: string
  path: string
  directory: string
  filename: string
}

export function DialogSelectFileContext(props: { onSelect: (path: string) => void }) {
  const file = useFile()
  const language = useLanguage()
  const layout = useLayout()
  const params = useParams()
  const dialog = useDialog()
  const sessionKey = createMemo(() => `${params.dir}${params.id ? "/" + params.id : ""}`)
  const tabs = createMemo(() => layout.tabs(sessionKey))

  const items = async (query: string): Promise<Entry[]> => {
    const text = query.trim()

    if (!text) {
      const loaded = file.tree.state("")?.loaded
      if (!loaded) await file.tree.list("")
      const nodes = file.tree.children("")
      const recent = tabs()
        .all()
        .map((tab) => file.pathFromTab(tab))
        .filter((p): p is string => !!p)
      const seen = new Set<string>()
      const entries: Entry[] = []
      for (const p of recent) {
        if (seen.has(p)) continue
        seen.add(p)
        entries.push({ id: p, path: p, directory: getDirectory(p), filename: getFilename(p) })
      }
      for (const node of nodes) {
        if (seen.has(node.path)) continue
        seen.add(node.path)
        entries.push({
          id: node.path,
          path: node.path,
          directory: getDirectory(node.path),
          filename: node.type === "directory" ? node.path + "/" : getFilename(node.path),
        })
      }
      return entries
    }

    const paths = await file.searchFilesAndDirectories(text)
    return paths.map((p) => ({
      id: p,
      path: p,
      directory: getDirectory(p),
      filename: p.endsWith("/") ? p : getFilename(p),
    }))
  }

  const handleSelect = (item: Entry | undefined) => {
    if (!item) return
    dialog.close()
    props.onSelect(item.path)
  }

  return (
    <Dialog class="pt-3 pb-0 !max-h-[480px]" transition>
      <List
        search={{
          placeholder: language.t("command.context.file.placeholder"),
          autofocus: true,
          hideIcon: true,
        }}
        emptyMessage={language.t("palette.empty")}
        loadingMessage={language.t("common.loading")}
        items={items}
        key={(item) => item.id}
        filterKeys={["path"]}
        onSelect={handleSelect}
      >
        {(item) => (
          <div class="w-full flex items-center gap-x-3 rounded-md pl-1 min-w-0">
            <FileIcon node={{ path: item.path, type: item.path.endsWith("/") ? "directory" : "file" }} class="shrink-0 size-4" />
            <div class="flex items-center text-14-regular min-w-0">
              <span class="text-text-weak whitespace-nowrap overflow-hidden overflow-ellipsis truncate min-w-0">
                {item.directory}
              </span>
              <span class="text-text-strong whitespace-nowrap">{item.filename}</span>
            </div>
          </div>
        )}
      </List>
    </Dialog>
  )
}
