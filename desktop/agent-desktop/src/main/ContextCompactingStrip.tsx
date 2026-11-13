import { useEffect, useState } from 'react'
import { useDesktop } from '../store'

/**
 * 压缩进行中提示条：只有压缩真的在跑时才出现，挂在输入框正上方。
 *
 * 它不拦输入、不带按钮 —— 压缩是运行时的内部步骤，完成后对话自动继续，
 * 用户不需要做决定。停留时长只说明「还在动」，不画进度百分比：摘要是模型
 * 一次生成，没有可报的分段进度。
 */
export function ContextCompactingStrip() {
  const { state, session } = useDesktop()
  // 只在对话真的停在这一步时出现：回复途中启动的后台摘要不占这一条。
  const active = state.contextBySession[session.id]?.blocking === true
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
    <div className="ctx-compacting" role="status" aria-live="polite">
      <span className="ctx-compacting-spinner" aria-hidden />
      <span className="ctx-compacting-title">正在压缩上下文…</span>
      <span className="ctx-compacting-hint">
        保留最近对话，较早内容折叠为摘要 · 压缩完成后自动继续
      </span>
      {seconds > 0 ? <span className="ctx-compacting-elapsed">{seconds}s</span> : null}
    </div>
  )
}
