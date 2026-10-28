import { isReasoningEffort, REASONING_EFFORT_USAGE } from '../llm/reasoning'
import type { SlashCommandDef } from './types'
import { parseWorkflowAction, type WorkflowSlashAction } from './workflow-action'

/** TUI slash commands — desktop runtime truth when using tui-host. */
export const TUI_SLASH_COMMANDS: SlashCommandDef[] = [
  {
    name: 'new',
    prefix: '/',
    description: '开始新会话',
    usage: '/new',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
  },
  {
    name: 'clear',
    prefix: '/',
    description: '清空当前视口消息',
    usage: '/clear',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
  },
  {
    name: 'compact',
    prefix: '/',
    description: '立即压缩上下文',
    usage: '/compact',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
  },
  {
    name: 'reasoning',
    prefix: '/',
    description: '推理强度',
    usage: `/reasoning [${REASONING_EFFORT_USAGE}]`,
    category: 'builtin',
    implemented: true,
    argsRequired: false,
    argPlaceholder: 'medium',
  },
  {
    name: 'tools',
    prefix: '/',
    description: '打开工具与权限设置',
    usage: '/tools',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
  },
  {
    name: 'plugins',
    prefix: '/',
    description: '打开插件设置',
    usage: '/plugins',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
  },
  {
    name: 'modules',
    prefix: '/',
    description: '打开核心模块面板',
    usage: '/modules',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
  },
  {
    name: 'workflow',
    prefix: '/',
    description: '工作流模板与 Run',
    usage: '/workflow [list|status|run|stop|save]',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
    argPlaceholder: 'list',
  },
  {
    name: 'config',
    prefix: '/',
    description: '打开设置',
    usage: '/config',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
  },
  {
    name: 'model',
    prefix: '/',
    description: '选择模型',
    usage: '/model',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
  },
  {
    name: 'help',
    prefix: '/',
    description: '显示斜杠命令帮助',
    usage: '/help',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
  },
  {
    name: 'resume',
    prefix: '/',
    description: '列出或恢复本地会话',
    usage: '/resume [id]',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
    argPlaceholder: '<session-id>',
  },
]

export type TuiSlashResult =
  | { kind: 'handled'; message: string }
  | { kind: 'open_settings'; section?: string }
  | { kind: 'workflow'; action: WorkflowSlashAction }
  | { kind: 'open_model' }
  | { kind: 'clear' }
  | { kind: 'new_session' }
  | { kind: 'compact' }
  | { kind: 'reasoning'; effort: string }
  | { kind: 'resume'; id: string | null }
  | { kind: 'help'; message: string }
  | { kind: 'error'; message: string }
  | null

export function dispatchTuiSlash(name: string, args: string): TuiSlashResult {
  const n = name.toLowerCase()
  switch (n) {
    case 'help':
      return {
        kind: 'help',
        message: TUI_SLASH_COMMANDS.map((c) => `/${c.name} — ${c.description}`).join('\n'),
      }
    case 'new':
      return { kind: 'new_session' }
    case 'clear':
      return { kind: 'clear' }
    case 'compact':
      return { kind: 'compact' }
    case 'reasoning': {
      const effort = (args.trim().split(/\s+/)[0] || 'medium').toLowerCase()
      if (!isReasoningEffort(effort)) {
        return {
          kind: 'error',
          message: `用法：/reasoning [${REASONING_EFFORT_USAGE}]`,
        }
      }
      return { kind: 'reasoning', effort }
    }
    case 'tools':
      return { kind: 'open_settings', section: '工具与权限' }
    case 'plugins':
      return { kind: 'open_settings', section: '插件' }
    case 'modules':
      return { kind: 'open_settings', section: '模块' }
    case 'workflow': {
      const parsed = parseWorkflowAction(args)
      if (!parsed.ok) return { kind: 'error', message: parsed.message }
      const action = parsed.action
      // Bare `/workflow`, and `save` without a graph, mean "show me the page".
      if (action.action === 'open' || (action.action === 'save' && !action.promptJson)) {
        return { kind: 'open_settings', section: '工作流' }
      }
      return { kind: 'workflow', action }
    }
    case 'config':
      return { kind: 'open_settings', section: '通用' }
    case 'model':
      return { kind: 'open_model' }
    case 'resume': {
      const id = args.trim().split(/\s+/)[0] || null
      return { kind: 'resume', id }
    }
    case 'quit':
      return { kind: 'handled', message: '桌面端请关闭窗口退出。' }
    default:
      return null
  }
}
