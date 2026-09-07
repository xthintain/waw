// 视觉常量：颜色 / 符号（grok-build 风格基调：克制配色 + bullet 状态点 + 分割线）
export const COLOR = {
  /** 主强调：用户输入符、连接点 */
  accent: '#7aa2f7',
  ok: '#9ece6a',
  err: '#f7768e',
  warn: '#e0af68',
  /** 思考流 */
  thinking: '#bb9af7',
  /** 工具 bullet / 名称 */
  tool: '#7dcfff',
} as const

export const SYMBOL = {
  bullet: '●',
  user: '❯',
  branch: '⎿',
  elide: '⋯',
  hline: '─',
  pending: '◌',
} as const

/** 毫秒 → 人类可读（工具耗时） */
export function formatMs(ms: number | undefined): string {
  if (ms == null) return '…'
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

/** token 数 → k 缩写（状态栏） */
export function formatTokens(n: number): string {
  if (n < 1000) return String(n)
  return `${(n / 1000).toFixed(1)}k`
}
