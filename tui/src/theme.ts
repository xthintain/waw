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
  /** 虚影三档灰阶：顶栏词标/数据值（ghost 词标，ghostFaint 副标与规则线） */
  ghost: '#7d85a3',
  ghostFaint: '#565f89',
  /** 词标 interpunct（除 user ❯ 外的唯一暖强调） */
  ember: '#ff9e64',
  /** 用户消息隔离区底色（Tokyo Night bg_highlight） */
  userBg: '#292e42',
} as const

export const SYMBOL = {
  bullet: '●',
  user: '❯',
  branch: '⎿',
  elide: '⋯',
  hline: '─',
  pending: '◌',
  /** 插件激活槽位（状态栏 ⧉ l/m） */
  slots: '⧉',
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

/**
 * 上下文水位分级：0=ok 1=warn 2=err。
 * 阈值是建议值（warn ≥60%、err ≥85%），调整只改这两个数。
 */
export function ctxLevel(used: number, window: number | null): 0 | 1 | 2 {
  if (!window || window <= 0 || used < 0) return 0
  const ratio = used / window
  if (ratio >= 0.85) return 2
  if (ratio >= 0.6) return 1
  return 0
}

/** 上下文计量显示：'12.4k/200k'；无窗口分母时只显示 used */
export function formatCtx(used: number, window: number | null): string {
  return window != null && window > 0
    ? `${formatTokens(used)}/${formatTokens(window)}`
    : formatTokens(used)
}
