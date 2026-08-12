import { createLogger } from '../../shared/logger'
import {
  btwExpanded,
  goalInstruction,
  goalUsageMessage,
  loopScheduleInstruction,
  loopUsageMessage,
  skillInvokeInstruction,
  workflowStubMessage,
} from './instructions'
import { clearGoal, patchGoal, readGoal, setGoalObjective } from './goal-store'
import { findCommand, isGoalSubcommand } from './registry'
import type { SlashDispatchResult, SlashInvocation } from './types'

const log = createLogger('slash.dispatch')

export interface DispatchContext {
  skillNames?: string[]
  skillPaths?: Record<string, string>
}

export function dispatchSlash(
  inv: SlashInvocation,
  ctx: DispatchContext = {},
): SlashDispatchResult {
  log.info('dispatch', { prefix: inv.prefix, command: inv.command, argsLen: inv.args.length })

  if (inv.prefix === '/') {
    return dispatchBuiltin(inv)
  }
  if (inv.prefix === '$') {
    return dispatchResource(inv, ctx)
  }
  return { kind: 'error', message: `未知前缀: ${inv.prefix}` }
}

function dispatchBuiltin(inv: SlashInvocation): SlashDispatchResult {
  const def = findCommand('/', inv.command)
  if (!def) {
    log.warn('unknown builtin', { command: inv.command })
    return { kind: 'passthrough', text: inv.raw }
  }

  if (!def.implemented) {
    if (inv.command === 'workflow') {
      log.info('workflow stub')
      return { kind: 'workflow_stub', message: workflowStubMessage() }
    }
    return { kind: 'error', message: `${def.usage}（尚未实现）` }
  }

  switch (inv.command) {
    case 'goal':
      return dispatchGoal(inv.args)
    case 'loop':
      return dispatchLoop(inv.args)
    case 'btw':
      return dispatchBtw(inv.args)
    default:
      return { kind: 'passthrough', text: inv.raw }
  }
}

function dispatchGoal(args: string): SlashDispatchResult {
  const trimmed = args.trim()
  if (!trimmed) {
    return { kind: 'error', message: goalUsageMessage() }
  }
  const first = trimmed.split(/\s+/)[0]?.toLowerCase() ?? ''
  if (isGoalSubcommand(first) && (first !== 'edit' || trimmed === first)) {
    const action = first as 'status' | 'pause' | 'resume' | 'clear'
    if (action === 'clear') {
      clearGoal()
      log.info('goal cleared')
      return { kind: 'goal_control', action: 'clear', message: '已清除 /goal 目标' }
    }
    const g = readGoal()
    if (action === 'status') {
      const msg = g
        ? `目标：${g.objective}\n状态：${g.paused ? '已暂停' : g.active ? '进行中' : '未激活'}`
        : '当前无活跃目标'
      return { kind: 'goal_control', action: 'status', message: msg }
    }
    if (action === 'pause') {
      patchGoal({ paused: true })
      return { kind: 'goal_control', action: 'pause', message: '已暂停 /goal 续跑' }
    }
    if (action === 'resume') {
      patchGoal({ paused: false, active: true })
      return { kind: 'goal_control', action: 'resume', message: '已恢复 /goal 续跑' }
    }
  }

  setGoalObjective(trimmed)
  log.info('goal set', { objective: trimmed.slice(0, 80) })
  return {
    kind: 'expand',
    command: 'goal',
    prompt: goalInstruction(trimmed),
    meta: { goalObjective: trimmed },
  }
}

function dispatchLoop(args: string): SlashDispatchResult {
  const trimmed = args.trim()
  if (!trimmed) {
    return { kind: 'error', message: loopUsageMessage() }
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

function dispatchResource(inv: SlashInvocation, ctx: DispatchContext): SlashDispatchResult {
  const def = findCommand('$', inv.command)
  if (!def) {
    log.warn('unknown resource command', { command: inv.command })
    return { kind: 'error', message: `未知命令: $${inv.command}` }
  }

  switch (inv.command) {
    case 'skill':
    case 'skills': {
      const name = inv.args.trim()
      if (!name) {
        log.info('open plugins panel skill tab')
        return { kind: 'open_panel', panel: 'plugins', tab: 'skill' }
      }
      const path = ctx.skillPaths?.[name]
      return {
        kind: 'expand',
        command: 'skill',
        prompt: skillInvokeInstruction(name, path),
        meta: { skillName: name },
      }
    }
    case 'mcp':
    case 'mcps':
      log.info('open plugins panel mcp tab')
      return { kind: 'open_panel', panel: 'plugins', tab: 'mcp' }
    case 'plugin':
    case 'plugins':
      log.info('open plugins panel')
      return { kind: 'open_panel', panel: 'plugins', tab: 'plugin' }
    default:
      return { kind: 'error', message: def.usage }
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
