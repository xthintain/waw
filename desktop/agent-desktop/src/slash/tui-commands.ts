import { isReasoningEffort, REASONING_EFFORT_USAGE } from '../llm/reasoning'
import {
  btwExpanded,
  goalInstruction,
  initInstruction,
  loopScheduleInstruction,
  loopUsageMessage,
} from './instructions'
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
    name: 'goal',
    prefix: '/',
    description: '会话目标：设定 / 查看 / 暂停 / 恢复 / 清除',
    usage: '/goal <目标> | /goal | /goal pause|resume|activate|clear',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
    argPlaceholder: '<目标>',
  },
  {
    name: 'plan',
    prefix: '/',
    description: 'Plan 模式：有序必须完成清单',
    usage: '/plan <目标> | /plan | /plan pause|resume|done|clear',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
    argPlaceholder: '<目标>',
  },
  {
    name: 'loop',
    prefix: '/',
    description: '调度周期性提示',
    usage: '/loop [间隔] <提示>',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
    argPlaceholder: '30m 检查 CI',
  },
  {
    name: 'btw',
    prefix: '/',
    description: '旁路提问，尽量不干扰主任务',
    usage: '/btw <问题>',
    category: 'builtin',
    implemented: true,
    argsRequired: true,
    argPlaceholder: '<问题>',
  },
  {
    name: 'subagent',
    prefix: '/',
    description: '派发子 agent 执行任务',
    usage: '/subagent <任务描述>',
    category: 'builtin',
    implemented: true,
    argsRequired: true,
    argPlaceholder: '<任务描述>',
  },
  {
    name: 'explore',
    prefix: '/',
    description: '代码探索：打开任务面板（可预填主题）',
    usage: '/explore [主题]',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
    argPlaceholder: '<主题>',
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
    name: 'explore',
    prefix: '/',
    description: '代码探索任务：后台运行，完成后唤醒模型或排队',
    usage: '/explore [主题]',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
    argPlaceholder: '会话 memory 写入链路',
  },
  {
    name: 'init',
    prefix: '/',
    description: '项目认知：让模型自行只读梳理当前工作区',
    usage: '/init [想了解的指定部分]',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
    argPlaceholder: 'agent-service',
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
  /** `/explore [topic]` — open the tasks panel, prefilled. */
  | { kind: 'explore'; topic: string }
  | { kind: 'clear' }
  | { kind: 'new_session' }
  | { kind: 'compact' }
  | { kind: 'reasoning'; effort: string }
  | { kind: 'resume'; id: string | null }
  | { kind: 'help'; message: string }
  /** Run a prompt in the conversation (the web dispatcher's `expand`). */
  | { kind: 'expand'; command: string; prompt: string }
  /** Goal capsule controls; the shell posts them to the host's `/goal`. */
  | { kind: 'goal'; action: 'get' | 'pause' | 'resume' | 'activate' | 'clear' }
  /** Plan status controls; the shell posts them to the host's `/plan/status`. */
  | { kind: 'plan'; action: 'get' | 'pause' | 'resume' | 'done' | 'clear' }
  /** Create a plan through the host's `/plan/create` (no model turn). */
  | {
      kind: 'plan-create'
      objective: string
      kindHint?: 'project' | 'feature' | 'problem'
    }
  /** Open the task panel; `topic` prefills the explore run's title. */
  | { kind: 'explore'; topic: string }
  | { kind: 'error'; message: string }
  | null

/** Commands the web platform owns but the TUI host can also serve. */
function dispatchLiveExtra(n: string, args: string): TuiSlashResult {
  switch (n) {
    case 'goal': {
      const trimmed = args.trim()
      const first = trimmed.split(/\s+/)[0]?.toLowerCase() ?? ''
      if (!trimmed || first === 'status') return { kind: 'goal', action: 'get' }
      if (first === 'confirm') return { kind: 'goal', action: 'activate' }
      if (first === 'pause' || first === 'resume' || first === 'activate' || first === 'clear') {
        return { kind: 'goal', action: first }
      }
      return { kind: 'expand', command: 'goal', prompt: goalInstruction(trimmed) }
    }
    case 'plan': {
      const trimmed = args.trim()
      const first = trimmed.split(/\s+/)[0]?.toLowerCase() ?? ''
      if (!trimmed || first === 'status') return { kind: 'plan', action: 'get' }
      if (first === 'pause' || first === 'resume' || first === 'done' || first === 'clear') {
        return { kind: 'plan', action: first }
      }
      const kindMatch = /^(project|feature|problem)\s+(.+)$/i.exec(trimmed)
      const kindHint = kindMatch?.[1]?.toLowerCase() as
        'project' | 'feature' | 'problem' | undefined
      return {
        kind: 'plan-create',
        objective: kindMatch ? kindMatch[2]!.trim() : trimmed,
        ...(kindHint ? { kindHint } : {}),
      }
    }
    case 'loop': {
      const trimmed = args.trim()
      if (!trimmed) return { kind: 'error', message: loopUsageMessage() }
      return { kind: 'expand', command: 'loop', prompt: loopScheduleInstruction(trimmed) }
    }
    case 'btw': {
      const question = args.trim()
      if (!question) return { kind: 'error', message: '用法: /btw <问题>' }
      return { kind: 'expand', command: 'btw', prompt: btwExpanded(question) }
    }
    case 'explore':
      // Bare `/explore` still opens the panel; the topic is only a prefill.
      return { kind: 'explore', topic: args.trim() }
    case 'subagent': {
      const task = args.trim()
      if (!task) {
        return { kind: 'error', message: '/subagent <任务描述> — 请提供子任务' }
      }
      return {
        kind: 'expand',
        command: 'subagent',
        prompt: `请使用 cmd::subagent 工具派发一个隔离子 agent 执行以下任务，并把子 agent 的结果汇报给我。\n任务：${task}`,
      }
    }
    default:
      return null
  }
}

export function dispatchTuiSlash(
  name: string,
  args: string,
  opts: { live?: boolean } = {},
): TuiSlashResult {
  const n = name.toLowerCase()
  // In demo mode (no TUI host) goal/plan/… belong to the web dispatcher; only a
  // live host can serve them, so leave them unclaimed there.
  if (opts.live !== false) {
    const extra = dispatchLiveExtra(n, args)
    if (extra) return extra
  }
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
    case 'explore':
      return { kind: 'explore', topic: args.trim() }
    case 'init':
      return { kind: 'expand', command: 'init', prompt: initInstruction(args.trim()) }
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
