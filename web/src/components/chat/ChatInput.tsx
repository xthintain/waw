import { useCallback, useEffect, useRef, useState } from 'react'
import type { Attachment } from '@waw/shared-types'
import { createLogger } from '../../shared/logger'
import { dispatchSlash, enrichWithAtRefs } from '../../lib/slash/dispatch'
import { parseInvocation } from '../../lib/slash/parse'
import { useSlashInput } from '../../lib/slash/useSlashInput'
import type { SlashDispatchResult } from '../../lib/slash/types'
import { SlashSuggestMenu } from './SlashSuggestMenu'

const log = createLogger('ChatInput')

export interface ChatSubmitPayload {
  /** 发给 LLM 的展开后文本 */
  prompt: string
  /** 输入框原始文本（UI 展示用） */
  displayText: string
  slashMeta?: Record<string, unknown>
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
  skillPaths?: Record<string, string>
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
  skillPaths,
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
  })

  const resolveSubmit = useCallback(
    (raw: string): SlashDispatchResult | { kind: 'plain'; prompt: string } => {
      const inv = parseInvocation(raw)
      if (!inv) {
        return { kind: 'plain', prompt: enrichWithAtRefs(raw) }
      }
      return dispatchSlash(inv, { skillPaths })
    },
    [skillPaths],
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
      onSystemNotice?.(resolved.message)
      setInput('')
      return
    }
    if (resolved.kind === 'workflow_stub') {
      onSystemNotice?.(resolved.message)
      setInput('')
      return
    }
    if (resolved.kind === 'open_panel') {
      onSlashPanel?.(resolved.panel, resolved.tab)
      setInput('')
      return
    }
    if (resolved.kind === 'btw') {
      if (busy) {
        log.warn('btw while busy', { question: resolved.question.slice(0, 60) })
      }
      onSubmit({
        prompt: enrichWithAtRefs(resolved.expanded),
        displayText: text,
        slashMeta: { command: 'btw' },
      })
      setInput('')
      return
    }
    if (resolved.kind === 'expand') {
      onSubmit({
        prompt: enrichWithAtRefs(resolved.prompt),
        displayText: text,
        slashMeta: { command: resolved.command, ...resolved.meta },
      })
      setInput('')
      return
    }
    if (resolved.kind === 'passthrough') {
      onSubmit({ prompt: enrichWithAtRefs(resolved.text), displayText: text })
      setInput('')
      return
    }

    onSubmit({ prompt: enrichWithAtRefs(text), displayText: text })
    setInput('')
  }, [input, pendingFiles.length, resolveSubmit, busy, onSubmit, onSystemNotice, onSlashPanel])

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
    <div className="relative border-t p-3">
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
          className="rounded border px-3 py-2 text-sm"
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
          placeholder="/goal /loop /btw · $skill $mcp · @路径"
          rows={1}
          className="min-h-[2.5rem] flex-1 resize-none overflow-y-hidden rounded border px-3 py-2 font-mono text-sm leading-relaxed"
          disabled={busy}
        />
        {busy ? (
          <button
            type="button"
            onClick={onInterrupt}
            disabled={activeRequestId === null}
            className="rounded bg-red-600 px-4 py-2 text-white disabled:opacity-50"
          >
            {activeRequestId ? '中断' : '处理中…'}
          </button>
        ) : (
          <button
            type="button"
            onClick={send}
            disabled={!connected || (!input.trim() && pendingFiles.length === 0)}
            className="rounded bg-gray-900 px-4 py-2 text-white disabled:opacity-50"
          >
            发送
          </button>
        )}
      </div>
    </div>
  )
}
