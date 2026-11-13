import { createLogger } from '../../shared/logger'
import {
  btwExpanded,
  goalInstruction,
  loopScheduleInstruction,
  mcpInvokeInstruction,
  pluginInvokeInstruction,
  skillInvokeInstruction,
  workflowUsageMessage,
} from './instructions'
import { formatGoalStatusMessage, readGoal } from './goal-store'
import { formatPlanStatusMessage, readPlan } from './plan-store'
import {
  findCommand,
  findDollarPanelCommand,
  findResourceByName,
  isGoalSubcommand,
  isPlanSubcommand,
} from './registry'
import type { SlashDispatchResult, SlashInvocation, SlashResourceItem } from './types'
import type { WorkflowSlashAction } from './workflow-action'

const log = createLogger('slash.dispatch')

export interface DispatchContext {
  resources?: SlashResourceItem[]
  /** @deprecated 优先用 resources */
  skillPaths?: Record<string, string>
  /** 当前对话 session：/goal、/plan 状态查询按会话读缓存（多会话不串） */
  sessionId?: string | null
}

function skillPathMap(ctx: DispatchContext): Record<string, string> {
  if (ctx.resources?.length) {
    const map: Record<string, string> = {}
    for (const r of ctx.resources) {
      if (r.kind === 'skill' && r.path) map[r.name] = r.path
    }
    return map
  }
  return ctx.skillPaths ?? {}
}

export function dispatchSlash(
  inv: SlashInvocation,
  ctx: DispatchContext = {},
): SlashDispatchResult {
  log.info('dispatch', { prefix: inv.prefix, command: inv.command, argsLen: inv.args.length })

  if (inv.prefix === '/') {
    return dispatchBuiltin(inv, ctx)
  }
  if (inv.prefix === '$') {
    return dispatchDollar(inv, ctx)
  }
  return { kind: 'error', message: `未知前缀: ${inv.prefix}` }
}

function dispatchBuiltin(inv: SlashInvocation, ctx: DispatchContext): SlashDispatchResult {
  const def = findCommand('/', inv.command)
  if (!def) {
    log.warn('unknown builtin', { command: inv.command })
    return { kind: 'passthrough', text: inv.raw }
  }

  if (!def.implemented) {
    return { kind: 'error', message: `${def.usage}（尚未实现）` }
  }

  switch (inv.command) {
    case 'goal':
      return dispatchGoal(inv.args, ctx)
    case 'plan':
      return dispatchPlan(inv.args, ctx)
    case 'loop':
      return dispatchLoop(inv.args)
    case 'btw':
      return dispatchBtw(inv.args)
    case 'workflow':
      return dispatchWorkflow(inv.args)
    case 'subagent':
      return dispatchSubagent(inv.args)
    default:
      return { kind: 'passthrough', text: inv.raw }
  }
}

function dispatchSubagent(args: string): SlashDispatchResult {
  const trimmed = args.trim()
  if (!trimmed) {
    return { kind: 'error', message: '/subagent <任务描述> — 请提供子任务' }
  }
  // 生成一条让主 agent 用 subagent 工具执行的指令
  const prompt = `请使用 subagent 工具派发一个隔离子 agent 执行以下任务，并把子 agent 的结果汇报给我。\n任务：${trimmed}`
  return { kind: 'expand', prompt, command: 'subagent' }
}

function dispatchWorkflow(args: string): SlashDispatchResult {
  const trimmed = args.trim()
  if (!trimmed) {
    return { kind: 'workflow', action: { action: 'open' } }
  }

  const space = trimmed.search(/\s/)
  const sub = (space < 0 ? trimmed : trimmed.slice(0, space)).toLowerCase()
  const rest = space < 0 ? '' : trimmed.slice(space).trim()

  if (sub === 'help' || sub === '-h' || sub === '--help') {
    return { kind: 'error', message: workflowUsageMessage() }
  }
  if (sub === 'pause' || sub === 'resume') {
    return {
      kind: 'error',
      message: `工作流 Run 不支持 ${sub}。取消请用 /workflow stop [runId]`,
    }
  }

  let action: WorkflowSlashAction
  switch (sub) {
    case 'list':
    case 'ls':
      action = { action: 'list' }
      break
    case 'status':
    case 'st':
      action = { action: 'status', runId: rest || undefined }
      break
    case 'run':
      if (!rest) return { kind: 'error', message: workflowUsageMessage() }
      action = { action: 'run', target: rest }
      break
    case 'stop':
    case 'cancel':
      action = { action: 'stop', runId: rest || undefined }
      break
    case 'save': {
      if (!rest) return { kind: 'error', message: workflowUsageMessage() }
      const jsonAt = rest.indexOf('{')
      if (jsonAt < 0) {
        action = { action: 'save', name: rest, description: '' }
      } else {
        const name = rest.slice(0, jsonAt).trim()
        if (!name) return { kind: 'error', message: workflowUsageMessage() }
        action = {
          action: 'save',
          name,
          description: '',
          promptJson: rest.slice(jsonAt).trim(),
        }
      }
      break
    }
    default:
      return { kind: 'error', message: workflowUsageMessage() }
  }

  log.info('workflow action', { action: action.action })
  return { kind: 'workflow', action }
}

function dispatchGoal(args: string, ctx: DispatchContext): SlashDispatchResult {
  const trimmed = args.trim()
  if (!trimmed) {
    return {
      kind: 'goal_control',
      action: 'get',
      message: formatGoalStatusMessage(readGoal(ctx.sessionId)),
    }
  }
  const first = trimmed.split(/\s+/)[0]?.toLowerCase() ?? ''
  if (isGoalSubcommand(first) && (first !== 'edit' || trimmed === first)) {
    const action = first as 'pause' | 'resume' | 'clear'
    if (action === 'clear') {
      return { kind: 'goal_control', action: 'clear', message: '已清除 /goal 目标' }
    }
    if (action === 'pause') {
      return { kind: 'goal_control', action: 'pause', message: '已暂停 /goal 续跑' }
    }
    if (action === 'resume') {
      return { kind: 'goal_control', action: 'resume', message: '已恢复 /goal 续跑' }
    }
  }

  log.info('goal set', { objective: trimmed.slice(0, 80) })
  return {
    kind: 'expand',
    command: 'goal',
    prompt: goalInstruction(trimmed),
    meta: { goalObjective: trimmed, goalAction: 'set' },
  }
}

function dispatchPlan(args: string, ctx: DispatchContext): SlashDispatchResult {
  const trimmed = args.trim()
  if (!trimmed || trimmed.toLowerCase() === 'status') {
    return {
      kind: 'plan_control',
      action: 'get',
      message: formatPlanStatusMessage(readPlan(ctx.sessionId)),
    }
  }
  const first = trimmed.split(/\s+/)[0]?.toLowerCase() ?? ''
  if (isPlanSubcommand(first) && trimmed === first) {
    if (first === 'pause') {
      return { kind: 'plan_control', action: 'pause', message: '已暂停 Plan' }
    }
    if (first === 'resume') {
      return { kind: 'plan_control', action: 'resume', message: '已恢复 Plan' }
    }
    if (first === 'done') {
      return { kind: 'plan_control', action: 'done', message: '已标记 Plan 完成' }
    }
    if (first === 'clear') {
      return { kind: 'plan_control', action: 'clear', message: '已清除 Plan，退出 Plan 模式' }
    }
    if (first === 'status') {
      return {
        kind: 'plan_control',
        action: 'get',
        message: formatPlanStatusMessage(readPlan(ctx.sessionId)),
      }
    }
  }

  let kindHint: 'project' | 'feature' | 'problem' | undefined
  let objective = trimmed
  const kindMatch = /^(project|feature|problem)\s+(.+)$/i.exec(trimmed)
  if (kindMatch) {
    kindHint = kindMatch[1]!.toLowerCase() as 'project' | 'feature' | 'problem'
    objective = kindMatch[2]!.trim()
  }

  log.info('plan create', { objective: objective.slice(0, 80), kindHint })
  return {
    kind: 'plan_control',
    action: 'create',
    objective,
    kindHint,
    message: '正在创建 Plan…',
  }
}

function dispatchLoop(args: string): SlashDispatchResult {
  const trimmed = args.trim()
  // 裸 `/loop` 和 `/loop list` 是「看任务」：任务列表有自己的面板，不占一轮模型。
  if (!trimmed || trimmed.toLowerCase() === 'list') {
    return { kind: 'schedules' }
  }
  log.info('loop expand', { args: trimmed.slice(0, 80) })
  return {
    kind: 'expand',
    command: 'loop',
    prompt: loopScheduleInstruction(trimmed),
    meta: { loopArgs: trimmed },
  }
}

function dispatchBtw(args: string): SlashDispatchResult {
  const q = args.trim()
  if (!q) {
    return { kind: 'error', message: '用法: /btw <问题>' }
  }
  log.info('btw', { question: q.slice(0, 80) })
  return { kind: 'btw', question: q, expanded: btwExpanded(q) }
}

function dispatchDollar(inv: SlashInvocation, ctx: DispatchContext): SlashDispatchResult {
  const resources = ctx.resources ?? []
  const name = inv.command
  const resource = findResourceByName(resources, name)

  if (resource) {
    const rest = inv.args.trim()
    if (resource.kind === 'skill') {
      const path = resource.path ?? skillPathMap(ctx)[resource.name]
      log.info('dollar skill', { name: resource.name })
      return {
        kind: 'expand',
        command: 'skill',
        prompt: [
          skillInvokeInstruction(resource.name, path),
          rest ? `\n## 用户附加说明\n${rest}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        meta: { skillName: resource.name, resourceId: resource.id, kind: resource.kind },
      }
    }
    if (resource.kind === 'mcp') {
      log.info('dollar mcp', { name: resource.name, loaded: resource.loaded })
      return {
        kind: 'expand',
        command: 'mcp',
        prompt: [
          mcpInvokeInstruction(resource.name, resource.loaded),
          rest ? `\n## 用户意图\n${rest}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        meta: { mcpName: resource.name, resourceId: resource.id, kind: resource.kind },
      }
    }
    log.info('dollar plugin', { name: resource.name, loaded: resource.loaded })
    return {
      kind: 'expand',
      command: 'plugin',
      prompt: [
        pluginInvokeInstruction(resource.name, resource.loaded),
        rest ? `\n## 用户意图\n${rest}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      meta: { pluginName: resource.name, resourceId: resource.id, kind: resource.kind },
    }
  }

  const panel = findDollarPanelCommand(name)
  if (panel) {
    const argName = inv.args.trim()
    if (argName && panel.tab === 'skill') {
      const byArg =
        findResourceByName(resources, argName) ??
        resources.find((r) => r.kind === 'skill' && r.name.toLowerCase() === argName.toLowerCase())
      if (byArg?.kind === 'skill') {
        const path = byArg.path ?? skillPathMap(ctx)[byArg.name]
        return {
          kind: 'expand',
          command: 'skill',
          prompt: skillInvokeInstruction(byArg.name, path),
          meta: { skillName: byArg.name, resourceId: byArg.id, kind: byArg.kind },
        }
      }
    }
    log.info('open plugins panel', { tab: panel.tab })
    return { kind: 'open_panel', panel: 'plugins', tab: panel.tab }
  }

  const hint =
    resources.length > 0
      ? `可用资源示例：${resources
          .slice(0, 5)
          .map((r) => `$${r.name}`)
          .join('、')}`
      : '当前 Hub 无已安装资源；可先到插件页安装，或输入 $skills / $mcps / $plugins 打开面板'
  return {
    kind: 'error',
    message: `未知资源: $${name}。输入 $ 可补全 skill / MCP / 插件名。\n${hint}`,
  }
}

/** 将 @引用 追加到用户可见输入后的 LLM 上下文块 */
export function enrichWithAtRefs(userText: string): string {
  const refs = userText.match(/(?:^|[\s(,])@([^\s,;]+)/g)
  if (!refs?.length) return userText
  const paths = refs.map((r) =>
    r
      .trim()
      .replace(/^@/, '')
      .replace(/^[,(\s]+/, ''),
  )
  const block = paths.map((p) => `- ${p}${p.endsWith('/') ? ' (目录)' : ''}`).join('\n')
  return `${userText}\n\n[路径引用]\n${block}`
}
