// 工具 Hub · 工作流运行：校验 / 提交 Run / 轮询状态（画布后续）。
import { useCallback, useEffect, useState } from 'react'
import type { WorkflowPrompt, WorkflowRunSummary } from '@waw/shared-types'
import { formatApiError, workflowsApi, workspaceApi } from '../../services/api'
import { useUiStore } from '../../stores/ui.store'
import { useWorkflowRunStore } from '../../stores/workflow-run.store'

const DEFAULT_PROMPT = `{
  "1": { "class_type": "InputText", "inputs": { "text": "你好" } },
  "2": { "class_type": "Agent", "inputs": { "prompt": ["1", 0] } },
  "3": { "class_type": "Output", "inputs": { "value": ["2", 0] } }
}`

export function WorkflowRunPanel() {
  const activeSessionId = useUiStore((s) => s.activeSessionId)
  const setActiveRunId = useWorkflowRunStore((s) => s.setActiveRunId)
  const [sessionId, setSessionId] = useState(activeSessionId ?? '')
  const [promptText, setPromptText] = useState(DEFAULT_PROMPT)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [run, setRun] = useState<WorkflowRunSummary | null>(null)
  const [sessions, setSessions] = useState<{ id: string; title: string }[]>([])
  const [nodeSummary, setNodeSummary] = useState<string[]>([])

  useEffect(() => {
    if (activeSessionId) setSessionId(activeSessionId)
  }, [activeSessionId])

  useEffect(() => {
    void workspaceApi
      .listSessions()
      .then((list) => setSessions(list.map((s) => ({ id: s.id, title: s.title }))))
      .catch(() => setSessions([]))
    void workflowsApi
      .objectInfo()
      .then((info) => setNodeSummary(Object.keys(info).sort()))
      .catch(() => setNodeSummary([]))
  }, [])

  const parsePrompt = useCallback((): WorkflowPrompt | null => {
    try {
      const parsed = JSON.parse(promptText) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setErr('prompt 必须是对象')
        return null
      }
      return parsed as WorkflowPrompt
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'JSON 解析失败')
      return null
    }
  }, [promptText])

  const onValidate = async () => {
    setErr(null)
    setInfo(null)
    const prompt = parsePrompt()
    if (!prompt) return
    setBusy(true)
    try {
      const r = await workflowsApi.validate({ prompt })
      if (r.ok) setInfo(`校验通过，执行顺序：${(r.order ?? []).join(' → ')}`)
      else setErr((r.errors ?? ['invalid']).join('; '))
    } catch (e) {
      setErr(formatApiError(e))
    } finally {
      setBusy(false)
    }
  }

  const onRun = async () => {
    setErr(null)
    setInfo(null)
    const sid = sessionId.trim()
    if (!sid) {
      setErr('请选择或填写 sessionId')
      return
    }
    const prompt = parsePrompt()
    if (!prompt) return
    setBusy(true)
    try {
      const created = await workflowsApi.createRun({ sessionId: sid, prompt })
      setRun(created)
      setActiveRunId(sid, created.id)
      setInfo(`已提交 run ${created.id}（${created.sandboxMode}）`)
    } catch (e) {
      setErr(formatApiError(e))
    } finally {
      setBusy(false)
    }
  }

  // 初始快照 + WS 推送终态一次性补全（替代 800ms 轮询）
  const lastTerminalRunId = useWorkflowRunStore((s) => s.lastTerminalRunId)
  useEffect(() => {
    if (!run) return
    void workflowsApi
      .getRun(run.id)
      .then(setRun)
      .catch(() => undefined)
  }, [run?.id])
  useEffect(() => {
    if (!run || !lastTerminalRunId || lastTerminalRunId !== run.id) return
    void workflowsApi
      .getRun(run.id)
      .then(setRun)
      .catch(() => undefined)
  }, [run, lastTerminalRunId])

  return (
    <div className="max-w-3xl space-y-4">
      <div>
        <h3 className="text-lg font-semibold">工作流运行</h3>
        <p className="mt-1 text-sm text-gray-500">
          ComfyUI API 格式 JSON · 必绑会话 · 节点目录见下方。模型可用 workflow_*
          内置工具建图、改模板（workflow::update_template）与运行。
        </p>
      </div>

      {nodeSummary.length > 0 && (
        <div className="ui-card bg-[var(--color-panel)] p-3 text-xs text-gray-600">
          <div className="mb-1 font-medium text-gray-800">可用节点（object_info）</div>
          <div className="flex flex-wrap gap-1">
            {nodeSummary.map((n) => (
              <span
                key={n}
                className="rounded-md bg-white px-1.5 py-0.5 font-mono ring-1 ring-[var(--color-line)]"
              >
                {n}
              </span>
            ))}
          </div>
        </div>
      )}

      <label className="block text-sm">
        <span className="text-[var(--color-ink-muted)]">会话 sessionId</span>
        <div className="mt-1 flex flex-wrap gap-2">
          <select
            className="ui-select ui-select--compact w-auto min-w-[12rem]"
            value={sessions.some((s) => s.id === sessionId) ? sessionId : ''}
            onChange={(e) => setSessionId(e.target.value)}
          >
            <option value="">选择会话…</option>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title} ({s.id.slice(0, 8)}…)
              </option>
            ))}
          </select>
          <input
            className="ui-field min-w-[12rem] flex-1 font-mono text-sm"
            value={sessionId}
            onChange={(e) => setSessionId(e.target.value)}
            placeholder="或粘贴 sessionId"
          />
        </div>
      </label>

      <label className="block text-sm">
        <span className="text-[var(--color-ink-muted)]">prompt JSON</span>
        <textarea
          className="ui-field mt-1 h-56 font-mono text-xs leading-relaxed"
          value={promptText}
          onChange={(e) => setPromptText(e.target.value)}
          spellCheck={false}
        />
      </label>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          className="ui-btn-ghost"
          onClick={() => void onValidate()}
        >
          校验
        </button>
        <button
          type="button"
          disabled={busy}
          className="ui-btn-primary"
          onClick={() => void onRun()}
        >
          提交 Run
        </button>
        {run && (run.status === 'queued' || run.status === 'running') && (
          <button
            type="button"
            className="ui-btn-danger"
            onClick={() => void workflowsApi.cancelRun(run.id).then(setRun)}
          >
            取消
          </button>
        )}
      </div>

      {busy && <p className="text-sm text-amber-700">处理中…</p>}
      {err && <p className="text-sm text-red-600">{err}</p>}
      {info && <p className="text-sm text-lime-700">{info}</p>}

      {run && (
        <div className="ui-card bg-[var(--color-panel)] p-3 text-sm">
          <div className="font-medium">
            Run {run.id.slice(0, 8)}… · {run.status} · sandbox={run.sandboxMode}
          </div>
          {run.error && <div className="mt-1 text-red-600">{run.error}</div>}
          {run.outputs && (
            <pre className="mt-2 overflow-auto text-xs">{JSON.stringify(run.outputs, null, 2)}</pre>
          )}
        </div>
      )}
    </div>
  )
}
