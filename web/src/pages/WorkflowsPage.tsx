// 工作流页：管理已保存的工作流模板（运行入口在工具 Hub）。
import { useCallback, useEffect, useState } from 'react'
import type { WorkflowTemplate } from '@waw/shared-types'
import { WorkflowCanvasEditor } from '../components/workflows/canvas'
import { formatApiError, workflowsApi } from '../services/api'
import { useUiStore } from '../stores/ui.store'

type EditorState =
  | { open: false }
  | { open: true; mode: 'create' }
  | { open: true; mode: 'edit'; template: WorkflowTemplate }

export function WorkflowsPage() {
  const setView = useUiStore((s) => s.setView)
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<string | null>(null)
  const [editor, setEditor] = useState<EditorState>({ open: false })

  const refresh = useCallback(async () => {
    setLoading(true)
    setErr(null)
    try {
      setTemplates(await workflowsApi.listTemplates())
    } catch (e) {
      setErr(formatApiError(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const onRemove = async (id: string) => {
    if (!window.confirm('删除该模板？')) return
    try {
      await workflowsApi.removeTemplate(id)
      await refresh()
    } catch (e) {
      setErr(formatApiError(e))
    }
  }

  if (editor.open) {
    return (
      <WorkflowCanvasEditor
        key={editor.mode === 'create' ? 'create' : editor.template.id}
        mode={editor.mode}
        template={editor.mode === 'edit' ? editor.template : null}
        onClose={(didSave) => {
          setEditor({ open: false })
          if (didSave) void refresh()
        }}
      />
    )
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="mb-1 text-xl font-semibold">工作流</h2>
          <p className="text-sm text-gray-500">
            已保存的工作流模板。运行请到「工具 → 工作流运行」。
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            className="rounded border border-gray-300 px-3 py-1.5 text-sm hover:bg-gray-50"
            onClick={() => setView('plugins')}
          >
            去运行
          </button>
          <button
            type="button"
            className="rounded bg-gray-900 px-3 py-1.5 text-sm text-white"
            onClick={() => setEditor({ open: true, mode: 'create' })}
          >
            新建模板
          </button>
        </div>
      </div>

      {loading && <p className="mb-3 text-sm text-sky-700">加载中…</p>}
      {err && <p className="mb-3 text-sm text-red-600">{err}</p>}

      {!loading && templates.length === 0 && (
        <button
          type="button"
          className="block w-full max-w-2xl rounded border border-dashed border-gray-300 p-6 text-left text-sm text-gray-500 hover:border-gray-400 hover:bg-gray-50"
          onClick={() => setEditor({ open: true, mode: 'create' })}
        >
          暂无已保存模板。点击此处新建一份画布工作流模板。
        </button>
      )}

      <ul className="max-w-2xl space-y-3">
        {templates.map((t) => (
          <li key={t.id} className="rounded border border-gray-200 p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="font-medium">{t.name}</div>
                {t.description && <div className="mt-1 text-sm text-gray-600">{t.description}</div>}
                <div className="mt-2 text-xs text-gray-400">
                  {Object.keys(t.prompt).length} 个节点 · 更新于{' '}
                  {new Date(t.updatedAt).toLocaleString()}
                </div>
              </div>
              <div className="flex shrink-0 gap-2">
                <button
                  type="button"
                  className="rounded border border-gray-300 px-2 py-1 text-sm hover:bg-gray-50"
                  onClick={() => setView('plugins')}
                >
                  运行
                </button>
                <button
                  type="button"
                  className="rounded border border-gray-300 px-2 py-1 text-sm hover:bg-gray-50"
                  onClick={() => setEditor({ open: true, mode: 'edit', template: t })}
                >
                  编辑
                </button>
                <button
                  type="button"
                  className="rounded border border-red-200 px-2 py-1 text-sm text-red-700 hover:bg-red-50"
                  onClick={() => void onRemove(t.id)}
                >
                  删除
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
