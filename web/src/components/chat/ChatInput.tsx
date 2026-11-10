import { useCallback, useEffect, useRef, useState } from 'react'
import type { Attachment } from '@waw/shared-types'
import { createLogger } from '../../shared/logger'
import { dispatchSlash, enrichWithAtRefs } from '../../lib/slash/dispatch'
import { parseInvocation } from '../../lib/slash/parse'
import { useSlashInput } from '../../lib/slash/useSlashInput'
import type { SlashDispatchResult } from '../../lib/slash/types'
import { executeWorkflowSlash, workflowSlashErrorMessage } from '../../lib/slash/workflow-action'
import { SlashSuggestMenu } from './SlashSuggestMenu'
import {
  isCursorOnFirstLine,
  isCursorOnLastLine,
  loadInputHistory,
  pushInputHistory,
  saveInputHistory,
} from '../../lib/input-history'

const log = createLogger('ChatInput')

export interface ChatSubmitPayload {
  /** 发给 LLM 的展开后文本 */
  prompt: string
  /** 输入框原始文本（UI 展示用） */
  displayText: string
  slashMeta?: Record<string, unknown>
  /** /goal 设定：与 run 同发，由 agent-service 写入会话 goal */
  goalObjective?: string
}

export interface ChatInputProps {
  busy: boolean
  connected: boolean
  pendingFiles: Attachment[]
  uploadProg: unknown
  onPickFiles: (files: FileList | File[]) => void
  onSubmit: (payload: ChatSubmitPayload) => void
  /** 运行中用户插队消息：把消息写入运行动作队列（而非中断后新开 run） */
  onQueue?: (payload: ChatSubmitPayload) => void
  onInterrupt: () => void
  activeRequestId: string | null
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
  /**
   * 有活跃 Plan 时，普通消息发送前拦截确认。
   * 返回 true 继续发送；false 取消。slash /plan 控制不走此门禁。
   */
  onConfirmPlanBeforeSend?: () => Promise<boolean>
  /** Hub 资源列表：`$` 按名称匹配 skill/mcp/plugin */
  resources?: import('../../lib/slash/types').SlashResourceItem[]
  /** 当前对话 session；/workflow run|status|stop 默认绑定此 ID */
  sessionId?: string | null
  /** 有上一轮用户消息时可重新生成助手回复 */
  canRegenerate?: boolean
  onRegenerate?: () => void
}

export function ChatInput({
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
  canRegenerate = false,
  onRegenerate,
}: ChatInputProps) {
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
      // A panel, not a run: the list is state the server already holds.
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
    <div className="relative">
      <SlashSuggestMenu
        items={slash.suggestions}
        selectedIndex={slash.selectedIndex}
        onSelect={slash.applySuggestion}
        anchorPrefix={slash.trigger?.prefix ?? '/'}
      />

      <div className="flex gap-2">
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
          className="ui-btn-ghost px-3 py-2"
          disabled={busy}
          onClick={() => fileInputRef.current?.click()}
          title="上传文件/图片"
        >
          📎
        </button>
        <button
          type="button"
          className="ui-btn-ghost px-3 py-2"
          disabled={!canRegenerate || !connected}
          onClick={() => onRegenerate?.()}
          title="重新生成上一轮回复"
          aria-label="重新生成"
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
            <path d="M3 12a9 9 0 1 0 3-6.7" />
            <path d="M3 4v5h5" />
          </svg>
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
          placeholder="/goal /loop · $资源名 · @路径"
          rows={1}
          className="ui-field min-h-[2.75rem] flex-1 resize-none overflow-y-hidden font-mono text-sm leading-relaxed"
        />
        {busy ? (
          <button
            type="button"
            onClick={onInterrupt}
            aria-label="中断"
            title="中断"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-600 text-white transition hover:bg-red-700"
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
            className="ui-btn-primary inline-flex h-10 w-10 shrink-0 items-center justify-center !px-0"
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
    </div>
  )
}
