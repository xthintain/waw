import { useCallback, useEffect, useRef, useState } from 'react'
import type { Attachment } from '@waw/shared-types'
import { createLogger } from '../../shared/logger'
import { dispatchSlash, enrichWithAtRefs } from '../../lib/slash/dispatch'
import { parseInvocation } from '../../lib/slash/parse'
import { useSlashInput } from '../../lib/slash/useSlashInput'
import type { SlashDispatchResult } from '../../lib/slash/types'
import { executeWorkflowSlash, workflowSlashErrorMessage } from '../../lib/slash/workflow-action'
import { SlashSuggestMenu } from './SlashSuggestMenu'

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
  onInterrupt: () => void
  activeRequestId: string | null
  onSlashPanel?: (panel: 'plugins' | 'workflows', tab?: 'skill' | 'mcp' | 'plugin') => void
  onSystemNotice?: (text: string) => void
  onGoalControl?: (payload: {
    action: 'set' | 'pause' | 'resume' | 'clear' | 'get'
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
}

export function ChatInput({
  busy,
  connected,
  pendingFiles,
  onPickFiles,
  onSubmit,
  onInterrupt,
  activeRequestId,
  onSlashPanel,
  onSystemNotice,
  onGoalControl,
  onPlanControl,
  onConfirmPlanBeforeSend,
  resources = [],
  sessionId = null,
}: ChatInputProps) {
  const [input, setInput] = useState('')
  const [cursor, setCursor] = useState(0)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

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
      return dispatchSlash(inv, { resources })
    },
    [resources],
  )

  const send = useCallback(() => {
    const text = input.trim()
    if (!text && pendingFiles.length === 0) return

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
    })()
  }, [
    input,
    pendingFiles.length,
    resolveSubmit,
    busy,
    onSubmit,
    onSystemNotice,
    onSlashPanel,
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
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send()
            }
          }}
          placeholder="/goal /loop · $资源名 · @路径"
          rows={1}
          className="ui-field min-h-[2.75rem] flex-1 resize-none overflow-y-hidden font-mono text-sm leading-relaxed"
          disabled={busy}
        />
        {busy ? (
          <button
            type="button"
            onClick={onInterrupt}
            disabled={activeRequestId === null}
            aria-label={activeRequestId ? '中断' : '处理中'}
            title={activeRequestId ? '中断' : '处理中…'}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-600 text-white transition hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {activeRequestId ? (
              <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden fill="currentColor">
                <rect x="6" y="6" width="12" height="12" rx="1.5" />
              </svg>
            ) : (
              <span
                className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white"
                aria-hidden
              />
            )}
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
