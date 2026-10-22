/** 界面文字与缩放：设置持久化 + 应用到 documentElement。 */

export type FontSizeId = 'sm' | 'md' | 'lg' | 'xl'
export type FontFamilyId = 'default' | 'system' | 'noto' | 'serif' | 'mono'

export const FONT_SIZE_PX: Record<FontSizeId, number> = {
  sm: 12,
  md: 14,
  lg: 16,
  xl: 18,
}

export const FONT_SIZE_OPTIONS: { value: FontSizeId; label: string }[] = [
  { value: 'sm', label: '小' },
  { value: 'md', label: '中' },
  { value: 'lg', label: '大' },
  { value: 'xl', label: '特大' },
]

export const FONT_FAMILY_CSS: Record<FontFamilyId, string> = {
  default: "'Noto Sans CJK SC', 'Segoe UI', sans-serif",
  system: "system-ui, -apple-system, 'Segoe UI', 'PingFang SC', sans-serif",
  noto: "'Noto Sans CJK SC', 'Noto Sans', sans-serif",
  serif: "'Noto Serif CJK SC', 'Source Han Serif SC', Georgia, serif",
  mono: "'Cascadia Mono', 'JetBrains Mono', 'Noto Sans Mono CJK SC', ui-monospace, monospace",
}

export const FONT_FAMILY_OPTIONS: { value: FontFamilyId; label: string }[] = [
  { value: 'default', label: '默认（Noto Sans）' },
  { value: 'system', label: '系统 UI' },
  { value: 'noto', label: 'Noto Sans' },
  { value: 'serif', label: '衬线（宋体系）' },
  { value: 'mono', label: '等宽' },
]

export const UI_ZOOM_MIN = 0.75
export const UI_ZOOM_MAX = 1.5
export const UI_ZOOM_STEP = 0.05
export const UI_ZOOM_DEFAULT = 1

export function clampUiZoom(value: number): number {
  if (!Number.isFinite(value)) return UI_ZOOM_DEFAULT
  const stepped = Math.round(value / UI_ZOOM_STEP) * UI_ZOOM_STEP
  return Math.min(UI_ZOOM_MAX, Math.max(UI_ZOOM_MIN, Number(stepped.toFixed(2))))
}

export function isFontSizeId(value: string): value is FontSizeId {
  return value in FONT_SIZE_PX
}

export function isFontFamilyId(value: string): value is FontFamilyId {
  return value in FONT_FAMILY_CSS
}
