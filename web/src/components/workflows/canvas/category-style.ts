/** 节点分类的统一视觉：侧栏卡片 + 画布标题色共用 */

export type CategoryVisual = {
  key: string
  label: string
  /** 单字徽章 */
  glyph: string
  /** 标题栏 / 强调色 */
  accent: string
  /** 浅底（侧栏徽章、画布节点 body） */
  soft: string
  /** 画布节点标题栏（LiteGraph `color`） */
  title: string
  /** 画布节点主体（LiteGraph `bgcolor`） */
  body: string
}

const FALLBACK: CategoryVisual = {
  key: 'other',
  label: '其他',
  glyph: '节',
  accent: '#8a6f58',
  soft: '#f3ebe3',
  title: '#6f5746',
  body: '#2a241f',
}

const BY_KEY: Record<string, CategoryVisual> = {
  input: {
    key: 'input',
    label: '输入',
    glyph: '入',
    accent: '#2f6fed',
    soft: '#e8f0fe',
    title: '#2a5bd7',
    body: '#1c2438',
  },
  agent: {
    key: 'agent',
    label: 'Agent',
    glyph: 'A',
    accent: '#c45c26',
    soft: '#fde6d4',
    title: '#b84f1c',
    body: '#2c221c',
  },
  output: {
    key: 'output',
    label: '输出',
    glyph: '出',
    accent: '#5c7a3a',
    soft: '#e8f0d8',
    title: '#4f6b32',
    body: '#1f2a1a',
  },
  text: {
    key: 'text',
    label: '文本',
    glyph: '文',
    accent: '#7c3aed',
    soft: '#f3e8ff',
    title: '#6d28d9',
    body: '#241b33',
  },
  json: {
    key: 'json',
    label: 'JSON',
    glyph: '{',
    accent: '#0f766e',
    soft: '#ccfbf1',
    title: '#0d9488',
    body: '#162624',
  },
  logic: {
    key: 'logic',
    label: '逻辑',
    glyph: '若',
    accent: '#b45309',
    soft: '#fef3c7',
    title: '#a16207',
    body: '#2a2416',
  },
  utils: {
    key: 'utils',
    label: '工具',
    glyph: '用',
    accent: '#64748b',
    soft: '#eef2f6',
    title: '#475569',
    body: '#1f242b',
  },
}

export function categoryVisual(category: string): CategoryVisual {
  const key = category.trim().toLowerCase()
  return (
    BY_KEY[key] ?? { ...FALLBACK, key: key || 'other', label: category.trim() || FALLBACK.label }
  )
}
