/**
 * `ui::report` — the model's pen for the desktop's report pane.
 *
 * A BUILT-IN tool, deliberately not a bundled plugin: the pane is a desktop
 * surface, and a plugin must stay independent of any one shell. The tool owns
 * the writes, the host reads the same files for its pane route, and the event
 * is the only link between them — nothing here knows the desktop exists.
 *
 * ONE tool with an `op`, not five tools: the surface is small and the choice is
 * part of what the model must understand (open a block, then keep it current),
 * so five near-identical schemas would cost context and teach less.
 *
 * The pane is for what the user should be able to watch or re-read WITHOUT the
 * chat: a long-running process, a parallel job, a result worth keeping. A block
 * is replaced in place — the model never appends "step done" lines to the
 * conversation for this.
 */
import { jsonResult } from '../_result.js'
import type { CallToolResult, ToolDefinition, ToolHandler } from '../../types.js'
import type { ToolRegistry } from '../../tool-registry.js'
import { REPORT_CAPS, stepCounts, type Report } from '../../../report/types.js'
import type { ReportService } from '../../../report/service.js'

export const REPORT_TOOL = 'ui::report'

const USAGE = `右侧「汇报」窗格：一块 = 一个进程 / 一次执行 / 一个持续关注的结果。多块并存，块多了窗格会自动折叠旧块（只有最新一块展开），所以放心多开。

什么时候用：
- 命令/任务还要跑一阵（安装、构建、部署、批量处理）：先 open 一块，步骤用 step 原地推进（不要每步都发聊天消息）。
- 多个后台进程同时跑：每个进程一块，各自更新。
- 有一份值得留着的结论/产物：用 summary + facts + artifacts 写成一块，别贴在正文里。

op：
- open   { report?, title, status?, note? } 建块或复用 id；status 默认 running
- update { report, title?, status?, note?, summary?, steps?, facts?, artifacts? } 改一块；steps/facts/artifacts 传了就是整体替换
- step   { report, key?, label, state?, detail? } 只动一个步骤；同 key 原地更新，省略 state 保持原状态
- get    { report? } 看一块或全部（完整内容）
- list   {} 看有哪些块（id/标题/状态/进度）

规则：
- status：running | done | failed | partial | cancelled；结束后必须改成终态，否则窗格一直显示运行中。
- 别在正文重复步骤流水；正文只讲结论，过程放窗格。
- 上限：每会话 ${REPORT_CAPS.reports} 块、每块 ${REPORT_CAPS.steps} 步；超长字段会被截断。`

/** What a write op returns: enough to confirm, not the whole block again. */
function brief(report: Report): Record<string, unknown> {
  const { done, total } = stepCounts(report)
  return {
    id: report.id,
    title: report.title,
    status: report.status,
    ...(total > 0 ? { progress: `${done}/${total}` } : {}),
    ...(report.note ? { note: report.note } : {}),
    updatedAt: report.updatedAt,
  }
}

const definition: ToolDefinition = {
  name: REPORT_TOOL,
  description:
    'Write blocks to the desktop report pane (right sidebar): one block per process / run / result. Steps update in place; many blocks coexist and older ones auto-collapse. Use it instead of narrating progress in chat.',
  inputSchema: {
    type: 'object',
    properties: {
      op: {
        type: 'string',
        enum: ['open', 'update', 'step', 'get', 'list'],
        description: 'open|update|step|get|list',
      },
      report: { type: 'string', description: 'Block id (open may set it; others require it)' },
      title: { type: 'string' },
      status: {
        type: 'string',
        enum: ['running', 'done', 'failed', 'partial', 'cancelled'],
        description: 'running while working; set a terminal value when it ends',
      },
      note: { type: 'string', description: 'One line: what is happening right now' },
      summary: { type: 'string', description: 'Markdown result text (left when the run ends)' },
      steps: {
        type: 'array',
        description: 'Replace the whole list; use op=step to touch one step cheaply',
        items: {
          type: 'object',
          properties: {
            key: { type: 'string', description: 'Stable id (auto from label when omitted)' },
            label: { type: 'string' },
            state: { type: 'string', enum: ['pending', 'running', 'done', 'failed', 'skipped'] },
            detail: { type: 'string', description: 'One line under the label' },
          },
          required: ['label'],
        },
      },
      facts: {
        type: 'array',
        description: 'Key numbers (≤8)',
        items: {
          type: 'object',
          properties: {
            label: { type: 'string' },
            value: { type: 'string' },
            tone: { type: 'string', enum: ['ok', 'warn', 'bad'] },
          },
          required: ['label', 'value'],
        },
      },
      artifacts: {
        type: 'array',
        description: 'Files / links the user can open (≤8)',
        items: {
          type: 'object',
          properties: {
            label: { type: 'string' },
            path: { type: 'string', description: 'Workspace-relative path' },
            url: { type: 'string' },
            note: { type: 'string' },
          },
          required: ['label'],
        },
      },
      key: { type: 'string', description: 'op=step: stable step id' },
      label: { type: 'string', description: 'op=step: step label' },
      state: {
        type: 'string',
        enum: ['pending', 'running', 'done', 'failed', 'skipped'],
        description: 'op=step: step state',
      },
      detail: { type: 'string', description: 'op=step: one line under the label' },
    },
    required: ['op'],
  },
  usage: USAGE,
  source: 'builtin',
  category: 'ui',
}

export function registerDesktopReportTools(registry: ToolRegistry, service: ReportService): void {
  const handler: ToolHandler = async (args, ctx): Promise<CallToolResult> => {
    // The pane is workspace-wide, not per bound project: the host route reads
    // the same `<workspaceRoot>/.waw/reports` files, so both ends agree.
    const op = String(args.op ?? '')
    const report = typeof args.report === 'string' ? args.report.trim() : undefined

    if (op === 'list') {
      const result = await service.list(ctx.sessionId)
      if (!result.ok) return jsonResult({ error: result.error }, true)
      return jsonResult({
        ok: true,
        reports: result.reports.map(brief),
        count: result.reports.length,
      })
    }

    if (op === 'get') {
      const result = await service.get(ctx.sessionId, report)
      if (!result.ok) return jsonResult({ error: result.error }, true)
      return jsonResult({ ok: true, reports: result.reports })
    }

    if (op === 'open') {
      const result = await service.open(ctx.sessionId, {
        ...(report ? { id: report } : {}),
        title: String(args.title ?? ''),
        ...(typeof args.status === 'string' ? { status: args.status } : {}),
        ...(typeof args.note === 'string' ? { note: args.note } : {}),
      })
      if (!result.ok) return jsonResult({ error: result.error }, true)
      return jsonResult({ ok: true, report: brief(result.report) })
    }

    if (op === 'update') {
      if (!report) return jsonResult({ error: 'report required for op=update' }, true)
      const result = await service.update(ctx.sessionId, {
        id: report,
        ...(typeof args.title === 'string' ? { title: args.title } : {}),
        ...(typeof args.status === 'string' ? { status: args.status } : {}),
        ...(typeof args.note === 'string' ? { note: args.note } : {}),
        ...(typeof args.summary === 'string' ? { summary: args.summary } : {}),
        ...(Array.isArray(args.steps) ? { steps: args.steps as never } : {}),
        ...(Array.isArray(args.facts) ? { facts: args.facts as never } : {}),
        ...(Array.isArray(args.artifacts) ? { artifacts: args.artifacts as never } : {}),
      })
      if (!result.ok) return jsonResult({ error: result.error }, true)
      return jsonResult({ ok: true, report: brief(result.report) })
    }

    if (op === 'step') {
      if (!report) return jsonResult({ error: 'report required for op=step' }, true)
      const result = await service.step(ctx.sessionId, {
        id: report,
        step: {
          ...(typeof args.key === 'string' ? { key: args.key } : {}),
          label: String(args.label ?? ''),
          ...(typeof args.state === 'string' ? { state: args.state } : {}),
          ...(typeof args.detail === 'string' ? { detail: args.detail } : {}),
        },
      })
      if (!result.ok) return jsonResult({ error: result.error }, true)
      return jsonResult({ ok: true, report: brief(result.report) })
    }

    return jsonResult(
      { error: `unknown op: ${op || '(missing)'}；用 open|update|step|get|list` },
      true,
    )
  }

  registry.register(definition, handler)
}
