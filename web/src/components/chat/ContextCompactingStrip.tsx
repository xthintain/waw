import { useEffect, useState } from 'react'
import type { ChatRunStatus } from '../../lib/chat-run-status'

/**
 * 压缩进行中提示条：只有压缩真的在跑时才出现，挂在输入区最上方。
 *
 * 不拦输入、不带按钮 —— 压缩是服务端的内部步骤，完成后同一轮对话自动继续。
 * 只报停留时长，不画进度：摘要是模型一次生成，没有可报的分段进度。
 */
export function ContextCompactingStrip({ status }: { status: ChatRunStatus | null }) {
  // 只在对话真的停在这一步时出现：后台摘要（下一次消息前才合并）不占这一条。
  const active = status?.blocking === true
  const [seconds, setSeconds] = useState(0)

  useEffect(() => {
    if (!active) {
      setSeconds(0)
      return
    }
    const startedAt = Date.now()
    const id = window.setInterval(() => {
      setSeconds(Math.floor((Date.now() - startedAt) / 1000))
    }, 1000)
    return () => window.clearInterval(id)
  }, [active])

  if (!active) return null
  return (
    <div
      role="status"
      aria-live="polite"
      className="mb-2 flex items-center gap-2 rounded-lg border border-[var(--color-line)] bg-[var(--color-panel-deep)] px-2.5 py-1.5 text-xs text-[var(--color-ink-muted)]"
    >
      <span className="chat-run-spinner shrink-0" aria-hidden />
      <span className="shrink-0 font-medium text-[var(--color-accent)]">正在压缩上下文…</span>
      <span className="min-w-0 truncate opacity-80">
        保留最近对话，较早内容折叠为摘要 · 压缩完成后自动继续
      </span>
      {seconds > 0 ? <span className="ml-auto shrink-0 tabular-nums">{seconds}s</span> : null}
    </div>
  )
}
