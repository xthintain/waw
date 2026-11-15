/**
 * `/workflow` on the desktop.
 *
 * The web command talks to gateway routes; here the same subcommands resolve to
 * the TUI host's `/workflow/*` routes, so a conversation started in the desktop
 * shell can list templates, start a stored graph, inspect or cancel a run without
 * opening Settings. Bare `/workflow` still opens the page (the visual half).
 *
 * Parsing lives here rather than in `dispatch.ts` so both runtimes read the same
 * grammar; the web dispatcher only wraps it in its own result kinds.
 */
import {
  isTuiHostConnected,
  probeTuiHost,
  tuiCancelWorkflowRun,
  tuiFetchWorkflowRuns,
  tuiFetchWorkflowTemplates,
  tuiSaveWorkflowTemplate,
  tuiStartWorkflowRun,
} from '../agent/tui-host-api'
import type { TuiWorkflowRun, TuiWorkflowRunStatus } from '../agent/tui-types'
import { isTerminalWorkflowStatus } from '../agent/workflow-run-store'
import { workflowUsageMessage } from './instructions'

export type WorkflowSlashAction =
  | { action: 'open' }
  | { action: 'list' }
  | { action: 'status'; runId?: string }
  | { action: 'run'; target: string }
  | { action: 'stop'; runId?: string }
  | { action: 'save'; name: string; description: string; promptJson?: string }

export type WorkflowActionParse =
  { ok: true; action: WorkflowSlashAction } | { ok: false; message: string }

const STATUS_LABEL: Record<TuiWorkflowRunStatus, string> = {
  queued: '排队中',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
}

/** `/workflow [sub] [args]` → an action, or the usage text explaining why not. */
export function parseWorkflowAction(args: string): WorkflowActionParse {
  const trimmed = args.trim()
  if (!trimmed) return { ok: true, action: { action: 'open' } }

  const space = trimmed.search(/\s/)
  const sub = (space < 0 ? trimmed : trimmed.slice(0, space)).toLowerCase()
  const rest = space < 0 ? '' : trimmed.slice(space).trim()

  if (sub === 'help' || sub === '-h' || sub === '--help') {
    return { ok: false, message: workflowUsageMessage() }
  }
  if (sub === 'pause' || sub === 'resume') {
    return { ok: false, message: `工作流 Run 不支持 ${sub}。取消请用 /workflow stop [runId]` }
  }

  switch (sub) {
    case 'list':
    case 'ls':
      return { ok: true, action: { action: 'list' } }
    case 'status':
    case 'st':
      return { ok: true, action: { action: 'status', runId: rest || undefined } }
    case 'run':
      if (!rest) return { ok: false, message: workflowUsageMessage() }
      return { ok: true, action: { action: 'run', target: rest } }
    case 'stop':
    case 'cancel':
      return { ok: true, action: { action: 'stop', runId: rest || undefined } }
    case 'save': {
      if (!rest) return { ok: false, message: workflowUsageMessage() }
      const jsonAt = rest.indexOf('{')
      if (jsonAt < 0) {
        return { ok: true, action: { action: 'save', name: rest, description: '' } }
      }
      const name = rest.slice(0, jsonAt).trim()
      if (!name) return { ok: false, message: workflowUsageMessage() }
      return {
        ok: true,
        action: {
          action: 'save',
          name,
          description: '',
          promptJson: rest.slice(jsonAt).trim(),
        },
      }
    }
    default:
      return { ok: false, message: workflowUsageMessage() }
  }
}

async function hostReady(): Promise<boolean> {
  return isTuiHostConnected() || (await probeTuiHost())
}

function graphSize(prompt: unknown): number {
  return prompt && typeof prompt === 'object' && !Array.isArray(prompt)
    ? Object.keys(prompt as Record<string, unknown>).length
    : 0
}

function formatRun(run: TuiWorkflowRun): string {
  const status = STATUS_LABEL[run.status] ?? run.status
  return [
    `${run.id} · ${status}`,
    run.templateId ? `模板 ${run.templateId}` : '临时图',
    run.progress ? `进度 ${run.progress.done}/${run.progress.total}` : '',
    run.currentNodeId ? `节点 ${run.currentNodeId}` : '',
    `会话 ${run.sessionId}`,
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * Execute one action against the host. Always resolves to a message to show in
 * the transcript — a slash command must never fail silently.
 */
export async function runWorkflowSlashAction(
  action: WorkflowSlashAction,
  ctx: { sessionId: string | null },
): Promise<string> {
  if (action.action === 'open') return '已打开 设置 → 工作流。'
  if (!(await hostReady())) {
    return 'TUI host 未连接 — 工作流模块不可用（先启动 pnpm --filter @waw/tui host）。'
  }

  switch (action.action) {
    case 'list': {
      const templates = await tuiFetchWorkflowTemplates()
      if (templates === null) return '工作流模块未启用 — 在 设置 → 模块 打开 workflow。'
      if (templates.length === 0) return '没有已保存的工作流模板。'
      return [
        `已保存模板（${templates.length}）：`,
        ...templates.map((t) => `- ${t.name}（${t.id}）· ${graphSize(t.prompt)} 节点`),
      ].join('\n')
    }
    case 'status': {
      const runs = await tuiFetchWorkflowRuns(ctx.sessionId ?? undefined)
      if (runs === null) return '工作流模块未启用 — 在 设置 → 模块 打开 workflow。'
      if (action.runId) {
        const run = runs.find((r) => r.id === action.runId)
        return run ? formatRun(run) : `未找到 Run：${action.runId}`
      }
      if (runs.length === 0) return '当前会话没有工作流 Run。'
      return runs.slice(0, 10).map(formatRun).join('\n')
    }
    case 'run': {
      if (!ctx.sessionId) return '当前没有会话，无法启动 Run。'
      const trimmed = action.target.trim()

      // `{promptJSON}` submits an ad-hoc graph; anything else names a template.
      if (trimmed.startsWith('{')) {
        let prompt: Record<string, unknown>
        try {
          const parsed = JSON.parse(trimmed) as unknown
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return 'prompt JSON 必须是「节点 id → 节点」的对象。'
          }
          prompt = parsed as Record<string, unknown>
        } catch (err) {
          return `prompt JSON 解析失败：${err instanceof Error ? err.message : String(err)}`
        }
        const result = await tuiStartWorkflowRun({ prompt, sessionId: ctx.sessionId })
        if (!result.ok) return `启动失败：${result.message ?? '未知错误'}`
        return `已提交 Run${result.run ? ` ${result.run.id}` : ''}（${graphSize(prompt)} 节点）`
      }

      const templates = await tuiFetchWorkflowTemplates()
      if (templates === null) return '工作流模块未启用 — 在 设置 → 模块 打开 workflow。'
      const template = templates.find((t) => t.id === trimmed || t.name === trimmed)
      if (!template) {
        return `未找到模板「${trimmed}」。可用 /workflow list 查看。`
      }
      const result = await tuiStartWorkflowRun({
        templateId: template.id,
        sessionId: ctx.sessionId,
      })
      if (!result.ok) return `启动失败：${result.message ?? '未知错误'}`
      return `已启动 Run${result.run ? ` ${result.run.id}` : ''}（${template.name}）`
    }
    case 'stop': {
      const runs = await tuiFetchWorkflowRuns(ctx.sessionId ?? undefined)
      if (runs === null) return '工作流模块未启用 — 在 设置 → 模块 打开 workflow。'
      const runId = action.runId ?? runs.find((r) => !isTerminalWorkflowStatus(r.status))?.id ?? ''
      if (!runId) return '当前会话没有正在运行的 Run。'
      const result = await tuiCancelWorkflowRun(runId)
      return result.ok ? `已取消 Run ${runId}` : `取消失败：${result.message ?? '未知错误'}`
    }
    case 'save': {
      if (!action.promptJson) {
        return '模板保存需要 {promptJSON}；也可以让模型调用 workflow::save。'
      }
      let prompt: Record<string, unknown>
      try {
        const parsed = JSON.parse(action.promptJson) as unknown
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return 'prompt JSON 必须是「节点 id → 节点」的对象。'
        }
        prompt = parsed as Record<string, unknown>
      } catch (err) {
        return `prompt JSON 解析失败：${err instanceof Error ? err.message : String(err)}`
      }
      const result = await tuiSaveWorkflowTemplate({
        name: action.name,
        description: action.description,
        prompt,
      })
      if (!result.ok) return `保存失败：${result.message ?? '未知错误'}`
      return `已保存模板「${action.name}」${result.template ? `（${result.template.id}）` : ''}`
    }
  }
}
