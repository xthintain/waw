/**
 * 失败结果的一句话 + 下一步。结构化视图和原文兜底共用，保证「为什么」和
 * 「接下来做什么」在任何形态里都同时出现。
 */
export function ResultFailure({
  reason,
  hint,
  next,
}: {
  reason: string
  hint?: string
  next: string
}) {
  return (
    <div className="tv-fail">
      <p className="tv-fail-reason">{reason || '工具调用失败'}</p>
      {hint ? <p className="tv-fail-hint">{hint}</p> : null}
      <p className="tv-next">{next}</p>
    </div>
  )
}
