import { useCallback, useEffect, useRef, useState, type Ref } from 'react'
import type { Attachment, LlmReasoningEffort } from '@waw/shared-types'
import type { ChatModelOption } from '../../lib/chat-llm-options'
import { ProviderIcon } from '../models/ProviderIcon'
import { SelectMenu } from '../ui/SelectMenu'
import { createLogger } from '../../shared/logger'
import { dispatchSlash, enrichWithAtRefs } from '../../lib/slash/dispatch'
import { parseInvocation } from '../../lib/slash/parse'
import { useSlashInput } from '../../lib/slash/useSlashInput'
import type { SlashDispatchResult, SlashSuggestItem } from '../../lib/slash/types'
import { executeWorkflowSlash, workflowSlashErrorMessage } from '../../lib/slash/workflow-action'
import {
  isCursorOnFirstLine,
  isCursorOnLastLine,
  loadInputHistory,
  pushInputHistory,
  saveInputHistory,
} from '../../lib/input-history'

const log = createLogger('TreeComposer')

export interface ChatSubmitPayload {
  /** 发给 LLM 的展开后文本 */
  prompt: string
  /** 输入框原始文本（UI 展示用） */
  displayText: string
  slashMeta?: Record<string, unknown>
  /** /goal 设定：与 run 同发，由 agent-service 写入会话 goal */
  goalObjective?: string
}

export interface TreeComposerProps {
  busy: boolean
  connected: boolean
  pendingFiles: Attachment[]
  onPickFiles: (files: FileList | File[]) => void
  onSubmit: (payload: ChatSubmitPayload) => void
  onQueue?: (payload: ChatSubmitPayload) => void
  onInterrupt: () => void
  onSlashPanel?: (panel: 'plugins' | 'workflows', tab?: 'skill' | 'mcp' | 'plugin') => void
  onSystemNotice?: (text: string) => void
  /** 裸 `/loop`：打开本会话的定时任务面板 */
  onOpenSchedules?: () => void
  onGoalControl?: (payload: {
    action: 'set' | 'pause' | 'resume' | 'clear' | 'get' | 'confirm'
    objective?: string
    message: string
  }) => void
  onPlanControl?: (payload: {
    action: 'create' | 'pause' | 'resume' | 'done' | 'get' | 'clear' | 'update_todo' | 'delete_todo'
    objective?: string
    kindHint?: 'project' | 'feature' | 'problem'
    title?: string
    todoId?: string
    todoTitle?: string
    todoStatus?: import('@waw/shared-types').PlanTodoStatus
    message: string
  }) => void
  onConfirmPlanBeforeSend?: () => Promise<boolean>
  resources?: import('../../lib/slash/types').SlashResourceItem[]
  sessionId?: string | null
  modelLoading: boolean
  modelError: string | null
  modelOptions: ChatModelOption[]
  selectedModelId: string
  reasoningEffort: LlmReasoningEffort
  reasoningOptions: { value: LlmReasoningEffort; label: string }[]
  onModelChange: (id: string) => void
  onReasoningChange: (effort: LlmReasoningEffort) => void
  onRetryModels?: () => void
  onOpenMore: () => void
  moreButtonRef?: Ref<HTMLButtonElement>
  modelDisabled?: boolean
}

export function TreeComposer({
  busy,
  connected,
  pendingFiles,
  onPickFiles,
  onSubmit,
  onQueue,
  onInterrupt,
  onSlashPanel,
  onSystemNotice,
  onOpenSchedules,
  onGoalControl,
  onPlanControl,
  onConfirmPlanBeforeSend,
  resources = [],
  sessionId = null,
  modelLoading,
  modelError,
  modelOptions,
  selectedModelId,
  reasoningEffort,
  reasoningOptions,
  onModelChange,
  onReasoningChange,
  onRetryModels,
  onOpenMore,
  moreButtonRef,
  modelDisabled,
}: TreeComposerProps) {
  const [input, setInput] = useState('')
  const [cursor, setCursor] = useState(0)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const historyRef = useRef<string[]>([])
  const historyIndexRef = useRef(-1)
  const draftRef = useRef('')

  useEffect(() => {
    historyRef.current = loadInputHistory(sessionId)
    historyIndexRef.current = -1
    draftRef.current = ''
  }, [sessionId])

  const slash = useSlashInput({
    value: input,
    onChange: setInput,
    cursor,
    onCursorChange: setCursor,
    resources,
  })

  const resolveSubmit = useCallback(
    (raw: string): SlashDispatchResult | { kind: 'plain'; prompt: string } => {
      const inv = parseInvocation(raw)
      if (!inv) {
        return { kind: 'plain', prompt: enrichWithAtRefs(raw) }
      }
      return dispatchSlash(inv, { resources, sessionId })
    },
    [resources, sessionId],
  )

  const rememberInput = (raw: string): void => {
    const next = pushInputHistory(historyRef.current, raw)
    historyRef.current = next
    saveInputHistory(sessionId, next)
    historyIndexRef.current = -1
    draftRef.current = ''
  }

  const send = useCallback(() => {
    const text = input.trim()
    if (!text && pendingFiles.length === 0) return
    if (text) rememberInput(text)

    const resolved = resolveSubmit(text)
    log.info('submit', { kind: resolved.kind, busy })

    if (resolved.kind === 'error') {
      onSystemNotice?.(resolved.message)
      return
    }
    if (resolved.kind === 'goal_control') {
      onGoalControl?.({
        action: resolved.action,
        objective: resolved.objective,
        message: resolved.message,
      })
      setInput('')
      return
    }
    if (resolved.kind === 'plan_control') {
      onPlanControl?.({
        action: resolved.action,
        objective: resolved.objective,
        kindHint: resolved.kindHint,
        title: resolved.title,
        todoId: resolved.todoId,
        todoTitle: resolved.todoTitle,
        todoStatus: resolved.todoStatus,
        message: resolved.message,
      })
      setInput('')
      return
    }
    if (resolved.kind === 'schedules') {
      // 面板而非 run：任务列表是服务端已有的状态。
      onOpenSchedules?.()
      setInput('')
      return
    }
    if (resolved.kind === 'workflow') {
      setInput('')
      void (async () => {
        try {
          const result = await executeWorkflowSlash(resolved.action, { sessionId })
          if (result.openPanel) onSlashPanel?.(result.openPanel)
          onSystemNotice?.(result.notice)
        } catch (e) {
          onSystemNotice?.(workflowSlashErrorMessage(e))
        }
      })()
      return
    }
    if (resolved.kind === 'open_panel') {
      onSlashPanel?.(resolved.panel, resolved.tab)
      setInput('')
      return
    }

    // 运行中普通消息 → 进入排队（插队信号）；勿清空输入，等确认后清
    if (busy && resolved.kind !== 'btw') {
      if (onQueue) {
        const qPrompt = (resolved as { prompt?: string }).prompt ?? text
        const qPayload: ChatSubmitPayload = {
          prompt: enrichWithAtRefs(qPrompt),
          displayText: text,
        }
        onQueue(qPayload)
        setInput('')
        return
      }
      onSystemNotice?.('当前仍在回复，请先中断或等结束后再发送')
      return
    }

    const buildPayload = (): ChatSubmitPayload | null => {
      if (resolved.kind === 'btw') {
        if (busy) {
          log.warn('btw while busy', { question: resolved.question.slice(0, 60) })
        }
        return {
          prompt: enrichWithAtRefs(resolved.expanded),
          displayText: text,
          slashMeta: { command: 'btw' },
        }
      }
      if (resolved.kind === 'expand') {
        return {
          prompt: enrichWithAtRefs(resolved.prompt),
          displayText: text,
          slashMeta: { command: resolved.command, ...resolved.meta },
          goalObjective:
            resolved.command === 'goal' && resolved.meta?.goalAction === 'set'
              ? String(resolved.meta.goalObjective ?? '')
              : undefined,
        }
      }
      if (resolved.kind === 'passthrough') {
        return { prompt: enrichWithAtRefs(resolved.text), displayText: text }
      }
      if (resolved.kind === 'plain') {
        return { prompt: enrichWithAtRefs(resolved.prompt), displayText: text }
      }
      return { prompt: enrichWithAtRefs(text), displayText: text }
    }

    const payload = buildPayload()
    if (!payload) return

    void (async () => {
      if (onConfirmPlanBeforeSend) {
        const ok = await onConfirmPlanBeforeSend()
        if (!ok) return
      }
      onSubmit(payload)
      setInput('')
      // 发送后保持焦点，便于连续输入
      queueMicrotask(() => textareaRef.current?.focus())
    })()
  }, [
    input,
    pendingFiles.length,
    resolveSubmit,
    busy,
    onSubmit,
    onSystemNotice,
    onSlashPanel,
    onOpenSchedules,
    onGoalControl,
    onPlanControl,
    onConfirmPlanBeforeSend,
    sessionId,
  ])

  useEffect(() => {
    const ta = textareaRef.current
    if (!ta) return
    const maxH = 160
    ta.style.height = 'auto'
    const contentH = ta.scrollHeight
    if (contentH > maxH) {
      ta.style.height = `${maxH}px`
      ta.style.overflowY = 'auto'
    } else {
      ta.style.height = `${Math.max(contentH, 40)}px`
      ta.style.overflowY = 'hidden'
    }
  }, [input])

  // 回复结束后若焦点落在页面空白处，收回输入框（避免 busy 期间曾 disabled 导致的失焦残留）
  const prevBusyRef = useRef(busy)
  useEffect(() => {
    const wasBusy = prevBusyRef.current
    prevBusyRef.current = busy
    if (wasBusy && !busy) {
      const ae = document.activeElement
      if (!ae || ae === document.body || ae === document.documentElement) {
        textareaRef.current?.focus()
      }
    }
  }, [busy])

  return (
    <div className="g-composer">
      <TreeSlashMenu
        items={slash.suggestions}
        selectedIndex={slash.selectedIndex}
        onSelect={slash.applySuggestion}
        anchorPrefix={slash.trigger?.prefix ?? '/'}
      />
      <div className="g-composer__card">
        <div className="g-composer__input-row">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            accept="image/*,.pdf,.txt,.md,.csv,.json,.doc,.docx,.xls,.xlsx"
            onChange={(e) => {
              if (e.target.files?.length) void onPickFiles(e.target.files)
              e.target.value = ''
            }}
          />
          <button
            type="button"
            className="g-composer__icon"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            title="上传文件/图片"
            aria-label="上传文件"
          >
            📎
          </button>
          <textarea
            ref={textareaRef}
            value={input}
            onChange={(e) => {
              setInput(e.target.value)
              setCursor(e.target.selectionStart ?? e.target.value.length)
            }}
            onSelect={(e) => {
              const t = e.target as HTMLTextAreaElement
              setCursor(t.selectionStart ?? 0)
            }}
            onClick={(e) => {
              const t = e.target as HTMLTextAreaElement
              setCursor(t.selectionStart ?? 0)
            }}
            onPaste={(e) => {
              const items = e.clipboardData?.files
              if (items && items.length > 0) {
                e.preventDefault()
                void onPickFiles(items)
              }
            }}
            onKeyDown={(e) => {
              if (slash.handleKeyDown(e)) return
              if (e.key === 'ArrowUp' && !e.altKey && !e.metaKey && !e.ctrlKey) {
                const ta = e.currentTarget
                if (!isCursorOnFirstLine(input, ta.selectionStart ?? 0)) return
                const hist = historyRef.current
                if (!hist.length) return
                e.preventDefault()
                if (historyIndexRef.current < 0) draftRef.current = input
                const nextIdx =
                  historyIndexRef.current < 0
                    ? hist.length - 1
                    : Math.max(0, historyIndexRef.current - 1)
                historyIndexRef.current = nextIdx
                const v = hist[nextIdx] ?? ''
                setInput(v)
                queueMicrotask(() => {
                  const el = textareaRef.current
                  if (!el) return
                  el.selectionStart = el.selectionEnd = v.length
                  setCursor(v.length)
                })
                return
              }
              if (e.key === 'ArrowDown' && !e.altKey && !e.metaKey && !e.ctrlKey) {
                const ta = e.currentTarget
                if (!isCursorOnLastLine(input, ta.selectionStart ?? 0)) return
                if (historyIndexRef.current < 0) return
                e.preventDefault()
                const hist = historyRef.current
                const nextIdx = historyIndexRef.current + 1
                if (nextIdx >= hist.length) {
                  historyIndexRef.current = -1
                  const draft = draftRef.current
                  setInput(draft)
                  queueMicrotask(() => {
                    const el = textareaRef.current
                    if (!el) return
                    el.selectionStart = el.selectionEnd = draft.length
                    setCursor(draft.length)
                  })
                  return
                }
                historyIndexRef.current = nextIdx
                const v = hist[nextIdx] ?? ''
                setInput(v)
                queueMicrotask(() => {
                  const el = textareaRef.current
                  if (!el) return
                  el.selectionStart = el.selectionEnd = v.length
                  setCursor(v.length)
                })
                return
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                send()
              }
            }}
            placeholder="输入消息，或 /goal /loop"
            rows={1}
            className="g-composer__textarea"
            aria-label="消息"
          />
          {busy ? (
            <button
              type="button"
              onClick={onInterrupt}
              aria-label="中断"
              title="中断"
              className="g-composer__stop"
            >
              <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden fill="currentColor">
                <rect x="6" y="6" width="12" height="12" rx="1.5" />
              </svg>
            </button>
          ) : (
            <button
              type="button"
              onClick={send}
              disabled={!connected || (!input.trim() && pendingFiles.length === 0)}
              aria-label="发送"
              title="发送"
              className="g-composer__send"
            >
              <svg
                viewBox="0 0 24 24"
                className="h-4 w-4"
                aria-hidden
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M5 12h14" />
                <path d="M13 6l6 6-6 6" />
              </svg>
            </button>
          )}
        </div>
        <div className="g-composer__tools">
          <div className="g-composer__model">
            <SelectMenu
              aria-label="模型"
              portal
              placement="top"
              value={selectedModelId}
              disabled={modelDisabled || modelLoading || modelOptions.length === 0}
              placeholder={modelLoading ? '加载模型…' : '未配置模型'}
              options={modelOptions.map((o) => ({
                value: o.model.id,
                label: o.model.label || o.model.modelId,
                description: o.model.label ? o.model.modelId : undefined,
                group: o.provider.name,
                icon: (
                  <ProviderIcon
                    name={o.provider.name}
                    icon={o.preset?.icon}
                    iconColor={o.preset?.iconColor}
                    size={18}
                  />
                ),
              }))}
              onChange={onModelChange}
              leading={(() => {
                const selected = modelOptions.find((o) => o.model.id === selectedModelId)
                return selected ? (
                  <ProviderIcon
                    name={selected.provider.name}
                    icon={selected.preset?.icon}
                    iconColor={selected.preset?.iconColor}
                    size={16}
                  />
                ) : undefined
              })()}
            />
          </div>
          <div className="g-composer__reason" role="group" aria-label="推理强度">
            {reasoningOptions.map((o) => (
              <button
                key={o.value}
                type="button"
                data-active={reasoningEffort === o.value}
                disabled={modelDisabled}
                onClick={() => onReasoningChange(o.value)}
              >
                {o.label}
              </button>
            ))}
          </div>
          <button
            ref={moreButtonRef}
            type="button"
            className="g-composer__more"
            onPointerDown={(e) => {
              e.stopPropagation()
            }}
            onClick={(e) => {
              e.stopPropagation()
              onOpenMore()
            }}
            aria-label="更多功能"
            title="工具、设置与运行信息"
          >
            功能
          </button>
          {modelError ? (
            <button type="button" className="g-composer__ghost" onClick={() => onRetryModels?.()}>
              重试模型
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function TreeSlashMenu({
  items,
  selectedIndex,
  onSelect,
  anchorPrefix,
}: {
  items: SlashSuggestItem[]
  selectedIndex: number
  onSelect: (item: SlashSuggestItem) => void
  anchorPrefix: string
}) {
  if (items.length === 0) return null
  return (
    <div className="g-slash" role="listbox" aria-label={`${anchorPrefix} 命令补全`}>
      {items.map((item, i) => (
        <button
          key={item.id}
          type="button"
          role="option"
          aria-selected={i === selectedIndex}
          data-active={i === selectedIndex}
          onMouseDown={(e) => {
            e.preventDefault()
            onSelect(item)
          }}
        >
          <span className="g-slash__label">{item.label}</span>
          <span className="g-slash__desc">{item.description}</span>
        </button>
      ))}
    </div>
  )
}
