// 按模型名解析上下文窗口，用作 OCR 请求的 max_tokens（每次新对话、无历史）。

const K = 1024

/** 从模型 id 解析上下文 token 上限（如 qwen35-a3b-64k → 65536）。 */
export function resolveOcrMaxTokens(model: string, fallback = 64 * K): number {
  const m = model.trim().toLowerCase()
  const match = m.match(/(?:^|[^0-9])(\d+)\s*k(?:\b|$)/i) ?? m.match(/-(\d+)k(?:-|$)/i)
  if (match) {
    const n = Number(match[1])
    if (Number.isFinite(n) && n > 0) return Math.floor(n * K)
  }
  return fallback
}
