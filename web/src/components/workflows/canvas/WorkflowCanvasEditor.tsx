import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  Session,
  ValidateWorkflowResult,
  WorkflowPrompt,
  WorkflowRunStatus,
  WorkflowRunSummary,
  WorkflowTemplate,
} from '@waw/shared-types'
import { formatApiError, workflowsApi, workspaceApi } from '../../../services/api'
import { useUiStore } from '../../../stores/ui.store'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { useWorkflowRunStore } from '../../../stores/workflow-run.store'
import { mapRunProgressTones } from './apply-run-progress'
import { EditorToolbar } from './editor-toolbar'
import { LiteGraphHost, type LiteGraphHostHandle } from './LiteGraphHost'
import { NodePalette } from './node-palette'
import { registerWorkflowNodes } from './node-registry'
import { autoLayoutPrompt, modelToPrompt, parseObjectInfo, promptToModel } from './prompt-graph'
import { RunDebugPanel } from './run-debug-panel'
import type { CanvasGraphModel, CanvasNodeDef } from './types'

const EMPTY_MODEL: CanvasGraphModel = { nodes: [], links: [] }
const TERMINAL_RUN_STATUS = new Set<WorkflowRunStatus>(['completed', 'failed', 'cancelled'])

function clonePrompt(prompt: WorkflowPrompt): WorkflowPrompt {
  return JSON.parse(JSON.stringify(prompt)) as WorkflowPrompt
}

function ensureLayout(prompt: WorkflowPrompt): WorkflowPrompt {
  const cloned = clonePrompt(prompt)
  return Object.values(cloned).some((node) => !node._meta?.ui) ? autoLayoutPrompt(cloned) : cloned
}

function formatValidation(result: ValidateWorkflowResult): string {
  if (result.ok) {
    return result.order?.length ? `校验通过：${result.order.length} 个节点` : '校验通过'
  }
  return result.errors?.length ? result.errors.join('\n') : '工作流校验未通过'
}

function isTerminalRun(run: WorkflowRunSummary): boolean {
  return TERMINAL_RUN_STATUS.has(run.status)
}

export function WorkflowCanvasEditor(props: {
  mode: 'create' | 'edit'
  template?: WorkflowTemplate | null
  onClose: (didSave: boolean) => void
}): JSX.Element {
  const { mode, template, onClose } = props
  const activeSessionId = useUiStore((s) => s.activeSessionId)
  const setActiveRunId = useWorkflowRunStore((s) => s.setActiveRunId)
  const hostRef = useRef<LiteGraphHostHandle | null>(null)
  const fitRequestedRef = useRef(false)

  const [defsState, setDefsState] = useState<CanvasNodeDef[]>([])
  const [graphModelState, setGraphModelState] = useState<CanvasGraphModel>(EMPTY_MODEL)
  const [sessions, setSessions] = useState<Session[]>([])
  const [name, setName] = useState(template?.name ?? '')
  const [description, setDescription] = useState(template?.description ?? '')
  const [sessionId, setSessionId] = useState(activeSessionId ?? '')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [dirty, setDirty] = useState(false)
  const [didSave, setDidSave] = useState(false)
  const [showJson, setShowJson] = useState(false)
  const [jsonText, setJsonText] = useState('')
  const [run, setRun] = useState<WorkflowRunSummary | null>(null)
  const [runActive, setRunActive] = useState(false)
  const [info, setInfo] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [pendingLeave, setPendingLeave] = useState(false)

  const defs = useMemo(() => defsState, [defsState])
  const initialModel = useMemo(() => graphModelState, [graphModelState])
  const locked = busy || runActive

  const promptFromHost = useCallback((): WorkflowPrompt => {
    const model = hostRef.current?.getModel() ?? initialModel
    return modelToPrompt(model)
  }, [initialModel])

  const applyRunTones = useCallback((nextRun: WorkflowRunSummary, prompt: WorkflowPrompt) => {
    hostRef.current?.applyTones(mapRunProgressTones(Object.keys(prompt), nextRun.nodes))
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setErr(null)

    async function load(): Promise<void> {
      try {
        const [objectInfo, sessionList] = await Promise.all([
          workflowsApi.objectInfo(),
          workspaceApi.listSessions(),
        ])
        if (cancelled) return

        const parsedDefs = parseObjectInfo(objectInfo)
        registerWorkflowNodes(parsedDefs)
        // 新建默认空画布，靠左侧节点库从零搭建；编辑载入模板
        const nextModel =
          template?.prompt != null
            ? promptToModel(ensureLayout(template.prompt), parsedDefs)
            : EMPTY_MODEL
        setDefsState(parsedDefs)
        setGraphModelState(nextModel)
        setSessions(sessionList)
        if (activeSessionId) setSessionId((current) => current || activeSessionId)
      } catch (e) {
        if (!cancelled) setErr(formatApiError(e))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [activeSessionId, template?.prompt])

  useEffect(() => {
    if (loading || fitRequestedRef.current || initialModel.nodes.length === 0) return
    fitRequestedRef.current = true
    const id = window.requestAnimationFrame(() => hostRef.current?.fitView())
    return () => window.cancelAnimationFrame(id)
  }, [initialModel, loading])

  const validateCurrent = useCallback(async (): Promise<WorkflowPrompt | null> => {
    const prompt = promptFromHost()
    const result = await workflowsApi.validate({ prompt })
    if (!result.ok) {
      setErr(formatValidation(result))
      setInfo(null)
      return null
    }
    setInfo(formatValidation(result))
    setErr(null)
    return prompt
  }, [promptFromHost])

  const handleValidate = useCallback(async () => {
    setBusy(true)
    try {
      await validateCurrent()
    } catch (e) {
      setErr(formatApiError(e))
      setInfo(null)
    } finally {
      setBusy(false)
    }
  }, [validateCurrent])

  const handleSave = useCallback(async () => {
    const trimmedName = name.trim()
    if (!trimmedName) {
      setErr('请填写模板名称')
      setInfo(null)
      return
    }

    setBusy(true)
    try {
      const prompt = await validateCurrent()
      if (!prompt) return

      if (mode === 'edit') {
        if (!template?.id) throw new Error('缺少模板 ID')
        await workflowsApi.updateTemplate(template.id, {
          name: trimmedName,
          description: description.trim(),
          prompt,
        })
      } else {
        await workflowsApi.createTemplate({
          name: trimmedName,
          description: description.trim(),
          prompt,
        })
      }
      setDirty(false)
      setDidSave(true)
      setInfo('保存成功')
      setErr(null)
    } catch (e) {
      setErr(formatApiError(e))
      setInfo(null)
    } finally {
      setBusy(false)
    }
  }, [description, mode, name, template?.id, validateCurrent])

  const handleRun = useCallback(async () => {
    const trimmedSessionId = sessionId.trim()
    if (!trimmedSessionId) {
      setErr('请选择或填写运行会话')
      setInfo(null)
      return
    }

    setBusy(true)
    try {
      const prompt = await validateCurrent()
      if (!prompt) return

      const created = await workflowsApi.createRun({ sessionId: trimmedSessionId, prompt })
      setActiveRunId(trimmedSessionId, created.id)
      setRun(created)
      setRunActive(!isTerminalRun(created))
      applyRunTones(created, prompt)
      setInfo(`Run 已提交：${created.id}`)
      setErr(null)

      // 提交后拉一次快照并套用节点色调；后续状态由 WS workflow_run_updated 推送驱动（不轮询）
      void workflowsApi
        .getRun(created.id)
        .then((nextRun) => {
          setRun(nextRun)
          applyRunTones(nextRun, prompt)
          if (isTerminalRun(nextRun)) {
            setRunActive(false)
            setInfo(`Run ${nextRun.status}`)
          }
        })
        .catch(() => undefined)
    } catch (e) {
      setErr(formatApiError(e))
      setInfo(null)
      setRunActive(false)
    } finally {
      setBusy(false)
    }
  }, [applyRunTones, sessionId, setActiveRunId, validateCurrent])

  const handleCancelRun = useCallback(async () => {
    if (!run?.id) return
    setBusy(true)
    try {
      const cancelled = await workflowsApi.cancelRun(run.id)
      setRun(cancelled)
      applyRunTones(cancelled, promptFromHost())
      setRunActive(false)
      setInfo('已请求取消 Run')
      setErr(null)
    } catch (e) {
      setErr(formatApiError(e))
    } finally {
      setBusy(false)
    }
  }, [applyRunTones, promptFromHost, run?.id])

  // WS 推送终态驱动：收到 run 终态后一次性拉取补全节点色调并收尾（替代 750ms 轮询）
  const lastTerminalRunId = useWorkflowRunStore((s) => s.lastTerminalRunId)
  useEffect(() => {
    if (!run || !lastTerminalRunId || lastTerminalRunId !== run.id) return
    if (runActive) {
      void workflowsApi
        .getRun(run.id)
        .then((nextRun) => {
          setRun(nextRun)
          applyRunTones(nextRun, promptFromHost())
          setRunActive(false)
          setInfo(`Run ${nextRun.status}`)
        })
        .catch(() => undefined)
    }
  }, [applyRunTones, promptFromHost, run?.id, runActive, lastTerminalRunId])

  const handleToggleJson = useCallback(() => {
    setShowJson((open) => {
      if (!open) setJsonText(JSON.stringify(promptFromHost(), null, 2))
      return !open
    })
  }, [promptFromHost])

  const handleApplyJson = useCallback(() => {
    try {
      const prompt = ensureLayout(JSON.parse(jsonText) as WorkflowPrompt)
      const model = promptToModel(prompt, defs)
      // 只用 setModel，避免改 initialModel 导致 LiteGraphHost 整树重挂载闪烁
      hostRef.current?.setModel(model)
      setDirty(true)
      setInfo('JSON 已应用')
      setErr(null)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'JSON 无效')
      setInfo(null)
    }
  }, [defs, jsonText])

  const handleAddNode = useCallback(
    (classType: string) => {
      if (locked) return
      const id = hostRef.current?.addNode(classType)
      if (!id) {
        setErr(`无法添加节点：${classType}`)
        return
      }
      setDirty(true)
      setErr(null)
    },
    [locked],
  )

  const handleBack = useCallback(() => {
    if (dirty) {
      setPendingLeave(true)
      return
    }
    onClose(didSave)
  }, [didSave, dirty, onClose])

  if (loading) {
    return <div className="p-4 text-sm text-[var(--color-ink-muted)]">正在加载工作流编辑器…</div>
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-[var(--color-line)] bg-[var(--color-surface)]">
      <EditorToolbar
        mode={mode}
        name={name}
        description={description}
        sessionId={sessionId}
        sessions={sessions}
        busy={busy}
        runActive={runActive}
        jsonOpen={showJson}
        onChangeName={(v) => {
          setName(v)
          setDirty(true)
        }}
        onChangeDescription={(v) => {
          setDescription(v)
          setDirty(true)
        }}
        onChangeSessionId={setSessionId}
        onBack={handleBack}
        onValidate={() => void handleValidate()}
        onRun={() => void handleRun()}
        onCancelRun={() => void handleCancelRun()}
        onSave={() => void handleSave()}
        onToggleJson={handleToggleJson}
      />

      <div className="flex min-h-0 flex-1">
        <NodePalette defs={defs} disabled={locked} onAddNode={handleAddNode} />

        <div className="relative flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">
            <LiteGraphHost
              ref={hostRef}
              defs={defs}
              initialModel={initialModel}
              locked={locked}
              onModelChange={() => setDirty(true)}
            />
          </div>

          {/* 浮层抽屉：不挤压画布高度，避免 ResizeObserver 闪烁 */}
          <section
            aria-hidden={!showJson}
            className={`absolute inset-x-0 bottom-0 z-20 border-t border-[var(--color-line)] bg-[var(--color-surface)]/95 shadow-[0_-8px_24px_rgb(31_22_18_/0.12)] backdrop-blur-sm transition-transform duration-200 ease-out ${
              showJson ? 'translate-y-0' : 'pointer-events-none translate-y-full'
            }`}
          >
            <div className="flex items-center justify-between gap-2 border-b border-[var(--color-line)] px-3 py-2">
              <h3 className="text-sm font-semibold text-[var(--color-ink)]">高级 JSON</h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="ui-btn-primary"
                  disabled={locked || !showJson}
                  onClick={handleApplyJson}
                >
                  应用
                </button>
                <button type="button" className="ui-btn-ghost" onClick={handleToggleJson}>
                  收起
                </button>
              </div>
            </div>
            <textarea
              className="h-52 w-full resize-none border-0 bg-transparent p-3 font-mono text-xs leading-relaxed text-[var(--color-ink)] outline-none"
              value={jsonText}
              disabled={locked || !showJson}
              onChange={(e) => setJsonText(e.target.value)}
              spellCheck={false}
            />
          </section>
        </div>

        <div className="w-80 shrink-0">
          <RunDebugPanel run={run} info={info} err={err} />
        </div>
      </div>

      <ConfirmDialog
        open={pendingLeave}
        title="未保存更改"
        message="当前工作流尚未保存，确定返回？"
        confirmLabel="离开"
        danger
        onCancel={() => setPendingLeave(false)}
        onConfirm={() => {
          setPendingLeave(false)
          onClose(didSave)
        }}
      />
    </div>
  )
}
