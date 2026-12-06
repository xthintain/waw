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
  // 默认栈与 styles/base.css 的 --app-font-family 保持一致：Segoe UI Variable
  // 的 Text 光学尺寸在前，中文退 Noto Sans SC → Noto Sans CJK SC → 雅黑。
  default:
    "'Segoe UI Variable Text', 'Segoe UI', 'Noto Sans SC', 'Noto Sans CJK SC', 'Microsoft YaHei UI', system-ui, sans-serif",
  // 「系统 UI」= 只按平台走，不指定 Windows 专属族名（Linux/macOS 用原生 UI 字）。
  system: "system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Noto Sans SC', sans-serif",
  // Noto 一档仍可用：装了 Noto Sans SC（字重全）就整屏 Noto，与默认栈的中文一致。
  noto: "'Noto Sans SC', 'Noto Sans CJK SC', 'Noto Sans', 'Segoe UI', sans-serif",
  // 中文衬线先给 Google 名（Windows 装的是这个），CJK 名留给 Linux；再退
  // Songti / SimSun 保证任何 Windows 都有真衬线，而不是掉到无衬线的 serif。
  serif:
    "'Noto Serif SC', 'Noto Serif CJK SC', 'Source Han Serif SC', 'Songti SC', SimSun, Georgia, 'Times New Roman', serif",
  mono: "'Cascadia Mono', 'Cascadia Code', 'JetBrains Mono', ui-monospace, Consolas, monospace",
}

/**
 * 标题族：只在有 `font-family: var(--app-font-display)` 的地方生效。
 *
 * 单独一份是因为 Segoe UI Variable 的 Display 光学尺寸在 20px 以上才好看——
 * 正文用它会让 13px 的字变窄变细。标题、面板大标题、空态主文案走这一档。
 */
export const FONT_FAMILY_DISPLAY: Record<FontFamilyId, string> = {
  default:
    "'Segoe UI Variable Display', 'Segoe UI Variable Text', 'Segoe UI', 'Noto Sans SC', 'Microsoft YaHei UI', system-ui, sans-serif",
  system: "system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Noto Sans SC', sans-serif",
  noto: "'Noto Sans SC', 'Noto Sans CJK SC', 'Noto Sans', 'Segoe UI', sans-serif",
  serif:
    "'Noto Serif SC', 'Noto Serif CJK SC', 'Source Han Serif SC', 'Songti SC', SimSun, Georgia, serif",
  mono: "'Cascadia Mono', 'Cascadia Code', 'JetBrains Mono', ui-monospace, Consolas, monospace",
}

export const FONT_FAMILY_OPTIONS: { value: FontFamilyId; label: string }[] = [
  { value: 'default', label: '默认（Segoe UI Variable）' },
  { value: 'system', label: '系统 UI' },
  { value: 'noto', label: 'Noto Sans' },
  { value: 'serif', label: '衬线（宋体系）' },
  { value: 'mono', label: '等宽' },
]

/**
 * 代码/路径/快捷键的等宽族。
 *
 * 与正文分开一份，是因为「文字类型」选等宽时正文变等宽、但代码块不该跟着换
 * 成别的等宽族——它一直是 Cascadia 优先。末尾的中文回退必须保留：mono 族只
 * 含西文，汉字会落到系统默认等宽，字形与正文差得很远。
 */
export const FONT_FAMILY_MONO: Record<FontFamilyId, string> = {
  default:
    "'Cascadia Mono', 'Cascadia Code', ui-monospace, 'SFMono-Regular', Consolas, 'Noto Sans SC', 'Microsoft YaHei UI', monospace",
  system:
    "ui-monospace, 'SFMono-Regular', Menlo, Consolas, 'Noto Sans SC', 'Microsoft YaHei UI', monospace",
  noto: "'Noto Sans Mono', 'Cascadia Mono', ui-monospace, Consolas, 'Noto Sans SC', monospace",
  serif: "'Cascadia Mono', ui-monospace, Consolas, 'Noto Serif SC', monospace",
  mono: "'Cascadia Mono', 'Cascadia Code', 'JetBrains Mono', ui-monospace, Consolas, 'Noto Sans SC', monospace",
}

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
