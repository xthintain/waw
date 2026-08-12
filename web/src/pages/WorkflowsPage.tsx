// 工作流页：仅展示已保存的工作流模板（运行入口在工具 Hub）。
import { useCallback, useEffect, useState } from 'react'
import type { WorkflowPrompt, WorkflowTemplate } from '@waw/shared-types'
import { formatApiError, workflowsApi } from '../services/api'
import { useUiStore } from '../stores/ui.store'

const SAMPLE_PROMPT = `{
  "1": { "class_type": "InputText", "inputs": { "text": "你好" } },
  "2": { "class_type": "Agent", "inputs": { "prompt": ["1", 0] } },
  "3": { "class_type": "Output", "inputs": { "value": ["2", 0] } }
}`

export function WorkflowsPage() {
  const setView = useUiStore((s) => s.setView)
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<string | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [promptText, setPromptText] = useState(SAMPLE_PROMPT)
  const [saving, setSaving] = useState(false)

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

  const onSave = async () => {
    setErr(null)
    const n = name.trim()
    if (!n) {
      setErr('请填写模板名称')
      return
    }
    let prompt: WorkflowPrompt
    try {
      prompt = JSON.parse(promptText) as WorkflowPrompt
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'JSON 无效')
      return
    }
    setSaving(true)
    try {
      await workflowsApi.createTemplate({
        name: n,
        description: description.trim(),
        prompt,
      })
      setCreateOpen(false)
      setName('')
      setDescription('')
      await refresh()
    } catch (e) {
      setErr(formatApiError(e))
    } finally {
      setSaving(false)
    }
  }

  const onRemove = async (id: string) => {
    if (!window.confirm('删除该模板？')) return
    try {
      await workflowsApi.removeTemplate(id)
      await refresh()
    } catch (e) {
      setErr(formatApiError(e))
    }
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
            onClick={() => setCreateOpen(true)}
          >
            新建模板
          </button>
        </div>
      </div>

      {loading && <p className="mb-3 text-sm text-sky-700">加载中…</p>}
      {err && <p className="mb-3 text-sm text-red-600">{err}</p>}

      {!loading && templates.length === 0 && (
        <p className="rounded border border-dashed border-gray-300 p-6 text-sm text-gray-500">
          暂无已保存模板。点击「新建模板」保存一份 prompt JSON。
        </p>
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
              <button
                type="button"
                className="shrink-0 rounded border border-red-200 px-2 py-1 text-sm text-red-700 hover:bg-red-50"
                onClick={() => void onRemove(t.id)}
              >
                删除
              </button>
            </div>
          </li>
        ))}
      </ul>

      {createOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-auto rounded-lg bg-white p-4 shadow-lg">
            <h3 className="text-lg font-semibold">新建工作流模板</h3>
            <label className="mt-3 block text-sm">
              名称
              <input
                className="mt-1 w-full rounded border border-gray-300 px-2 py-1.5"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="mt-3 block text-sm">
              说明
              <input
                className="mt-1 w-full rounded border border-gray-300 px-2 py-1.5"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
            <label className="mt-3 block text-sm">
              prompt JSON
              <textarea
                className="mt-1 h-48 w-full rounded border border-gray-300 p-2 font-mono text-xs"
                value={promptText}
                onChange={(e) => setPromptText(e.target.value)}
                spellCheck={false}
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                className="rounded border border-gray-300 px-3 py-1.5 text-sm"
                onClick={() => setCreateOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                disabled={saving}
                className="rounded bg-gray-900 px-3 py-1.5 text-sm text-white disabled:opacity-50"
                onClick={() => void onSave()}
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
