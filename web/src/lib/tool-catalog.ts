// 工具目录字典：集中管理工具分类/能力特征/展示元数据。
// 工具名不硬编码在业务组件里；统一从此字典 + 后端 GET /tools/catalog 解析。
// 设计：canonical 名 → 能力特征标记（用于渲染分支）；category → 展示元数据（icon/bar/badge）。

/** 分类展示元数据（icon / 卡片配色）。 */
export interface CategoryMeta {
  icon: string
  bar: string
  badge: string
}

export const TOOL_CATEGORY_META: Record<string, CategoryMeta> = {
  workflow: {
    icon: '🛠️',
    bar: 'border-violet-200 bg-violet-50/80',
    badge: 'bg-violet-100 text-violet-800',
  },
  cmd: {
    icon: '⌨️',
    bar: 'border-indigo-200 bg-indigo-50/80',
    badge: 'bg-indigo-100 text-indigo-800',
  },
  fs: {
    icon: '🗂️',
    bar: 'border-emerald-200 bg-emerald-50/80',
    badge: 'bg-emerald-100 text-emerald-800',
  },
  shell: {
    icon: '💻',
    bar: 'border-stone-300 bg-stone-50/90',
    badge: 'bg-stone-200 text-stone-800',
  },
  sandbox: { icon: '🖥️', bar: 'border-cyan-200 bg-cyan-50/80', badge: 'bg-cyan-100 text-cyan-800' },
  plugin: { icon: '📦', bar: 'border-rose-200 bg-rose-50/80', badge: 'bg-rose-100 text-rose-800' },
  tool: { icon: '🧩', bar: 'border-teal-200 bg-teal-50/80', badge: 'bg-teal-100 text-teal-800' },
  web: {
    icon: '🌐',
    bar: 'border-orange-200 bg-orange-50/80',
    badge: 'bg-orange-100 text-orange-800',
  },
  session: { icon: '💬', bar: 'border-blue-200 bg-blue-50/80', badge: 'bg-blue-100 text-blue-800' },
  workspace: { icon: '📁', bar: 'border-sky-200 bg-sky-50/80', badge: 'bg-sky-100 text-sky-800' },
  code: { icon: '🗺️', bar: 'border-lime-200 bg-lime-50/80', badge: 'bg-lime-100 text-lime-800' },
  misc: { icon: '🔧', bar: 'border-gray-200 bg-gray-50/90', badge: 'bg-gray-200 text-gray-700' },
  ui: {
    icon: '🖼️',
    bar: 'border-fuchsia-200 bg-fuchsia-50/80',
    badge: 'bg-fuchsia-100 text-fuchsia-800',
  },
  bdy: { icon: '☁️', bar: 'border-sky-200 bg-sky-50/80', badge: 'bg-sky-100 text-sky-800' },
}

export const TOOL_CATEGORY_DEFAULT: CategoryMeta = {
  icon: '🔧',
  bar: 'border-gray-200 bg-gray-50/90',
  badge: 'bg-gray-200 text-gray-700',
}

export function categoryMeta(category?: string): CategoryMeta {
  return (category && TOOL_CATEGORY_META[category]) || TOOL_CATEGORY_DEFAULT
}

/**
 * 能力特征标记：渲染分支不再靠工具名，而靠这些语义标记。
 * 由后端 catalog 的 category / 已知工具名集合推导，避免业务组件写死工具名。
 */
export interface ToolCapability {
  /** 属 shell 类：参数用原文 command 展示、结果解析为 {stdout,stderr} */
  isShell: boolean
  /** apply_patch：patch 用原文展示，避免 JSON.stringify 把真换行显示成 \\n */
  isPatch: boolean
  /** workflow run/fill_run：tool_result 需挂进度轨 */
  isWorkflowRun: boolean
  /** plugin install：结果 JSON 需结构化展示 */
  isInstall: boolean
}

const EMPTY_CAP: ToolCapability = {
  isShell: false,
  isPatch: false,
  isWorkflowRun: false,
  isInstall: false,
}

/**
 * 从工具名 + 分类推断能力特征。
 * 规则以「分类/名称模式」表达，集中在此字典；新增工具只需改这里，不改业务组件。
 */
export function toolCapability(name: string, category?: string): ToolCapability {
  const n = name || ''
  const cat = category || n.split('::')[0] || ''
  // shell 族（shell::exec / bash / run_command 兼容历史）
  if (cat === 'shell' || n === 'bash' || n === 'run_command') {
    return { isShell: true, isPatch: false, isWorkflowRun: false, isInstall: false }
  }
  if (n === 'cmd::apply_patch' || n === 'fs::apply_patch' || n.endsWith('::apply_patch')) {
    return { isShell: false, isPatch: true, isWorkflowRun: false, isInstall: false }
  }
  if (cat === 'workflow' && (n.endsWith('::run') || n.endsWith('::fill_run'))) {
    return { isShell: false, isPatch: false, isWorkflowRun: true, isInstall: false }
  }
  if (cat === 'plugin' && n.endsWith('::install')) {
    return { isShell: false, isPatch: false, isWorkflowRun: false, isInstall: true }
  }
  return EMPTY_CAP
}

/** canonical 名裁剪为展示名（与后端 toDisplayName 一致）：`cmd::` 去前缀。 */
export function toolDisplayName(name: string): string {
  return name?.startsWith('cmd::') ? name.slice('cmd::'.length) : name
}
