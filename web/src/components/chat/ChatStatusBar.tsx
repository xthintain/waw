import type { LlmReasoningEffort } from '@waw/shared-types'

export interface ChatRunStatus {
  usedTokens: number
  limitTokens: number
  thresholdTokens: number
  compressed: boolean
  /** 异步上下文压缩进行中 */
  compressing?: boolean
  /** 下次对话需等待压缩完成 */
  compressionPending?: boolean
  elapsedMs: number
  running: boolean
  gitBranch?: string
  gitRemote?: string
  remoteLabel?: string
  remoteStatus?: string
  workspaceName?: string
  primaryRoot?: string
  writableRoots?: string[]
}

export function formatTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1000) return `${Math.round(n / 1000)}k`
  return String(n)
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(1)}s`
  const m = Math.floor(s / 60)
  const rest = Math.round(s % 60)
  return `${m}:${String(rest).padStart(2, '0')}`
}

export function ChatStatusBar({
  status,
  onInterrupt,
}: {
  status: ChatRunStatus | null
  onInterrupt?: () => void
}) {
  if (!status) return null
  const pct =
    status.limitTokens > 0
      ? Math.min(100, Math.round((status.usedTokens / status.limitTokens) * 100))
      : 0
  const overThreshold = status.usedTokens >= status.thresholdTokens

  return (
    <div className="chat-status-bar">
      <div className="flex min-w-[10rem] flex-1 items-center gap-2">
        <span className="shrink-0">上下文</span>
        <div className="h-1 min-w-[5rem] flex-1 overflow-hidden rounded-full bg-[var(--color-panel-deep)]">
          <div
            className={
              overThreshold
                ? 'h-full rounded-full bg-[var(--color-warn)] transition-all'
                : 'h-full rounded-full bg-[var(--color-ok)] transition-all'
            }
            style={{ width: `${pct}%` }}
          />
        </div>
        <span className="tabular-nums text-[var(--color-ink)]">
          {formatTokenCount(status.usedTokens)} / {formatTokenCount(status.limitTokens)}
          {status.compressed ? ' · 已压缩' : ''}
          {status.compressing ? ' · 压缩中…' : ''}
          {status.compressionPending ? ' · 等待压缩…' : ''}
        </span>
      </div>

      {(status.running || status.elapsedMs > 0) && (
        <div className="flex items-center gap-1.5 tabular-nums">
          {status.running && (
            <span className="inline-flex h-3 w-3 shrink-0 items-center justify-center">
              <span className="chat-run-spinner" aria-hidden />
            </span>
          )}
          <span>本轮</span>
          <span className="text-[var(--color-ink)]">
            {status.running
              ? `${formatDuration(status.elapsedMs)}…`
              : formatDuration(status.elapsedMs)}
          </span>
        </div>
      )}

      {status.running && onInterrupt && (
        <button
          type="button"
          onClick={onInterrupt}
          aria-label="停止"
          title="停止运行与对话（Esc）"
          className="inline-flex shrink-0 items-center gap-1 rounded-md bg-red-600 px-2.5 py-1 text-[0.6875rem] font-semibold text-white shadow transition hover:bg-red-700"
        >
          <svg viewBox="0 0 24 24" className="h-3 w-3" aria-hidden fill="currentColor">
            <rect x="6" y="6" width="12" height="12" rx="1.5" />
          </svg>
          停止
        </button>
      )}

      {status.gitBranch && (
        <div className="flex max-w-[14rem] items-center gap-1 truncate" title={status.gitRemote}>
          <svg
            viewBox="0 0 16 16"
            className="h-3.5 w-3.5 shrink-0 fill-current opacity-70"
            aria-hidden
          >
            <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.65 7.65 0 0 1 2-.27c.68.01 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
          </svg>
          <span className="truncate font-medium text-[var(--color-ink)]">{status.gitBranch}</span>
        </div>
      )}

      {status.workspaceName && (
        <div
          className="flex max-w-[16rem] items-center gap-1 truncate"
          title={[status.primaryRoot, ...(status.writableRoots ?? []).slice(1)].join('\n')}
        >
          <span>项目根</span>
          <span className="truncate font-medium text-[var(--color-ink)]">
            {status.workspaceName}
            {status.writableRoots && status.writableRoots.length > 1
              ? ` +${status.writableRoots.length - 1}`
              : ''}
          </span>
        </div>
      )}

      <div
        className="flex max-w-[18rem] items-center gap-1 truncate"
        title={status.remoteLabel ?? 'local'}
      >
        <span>执行面</span>
        <span className="truncate font-medium text-[var(--color-ink)]">
          {status.remoteLabel
            ? `${status.remoteLabel}${status.remoteStatus ? ` · ${status.remoteStatus}` : ''}`
            : 'local'}
        </span>
      </div>
    </div>
  )
}

export function reasoningOptionsForModel(
  supported?: LlmReasoningEffort[],
): { value: LlmReasoningEffort; label: string }[] {
  const all = [
    { value: 'off' as const, label: '关' },
    { value: 'low' as const, label: '低' },
    { value: 'medium' as const, label: '中' },
    { value: 'high' as const, label: '高' },
  ]
  if (!supported?.length) return all
  return all.filter((o) => supported.includes(o.value))
}
