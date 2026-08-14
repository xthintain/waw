import type { WorkflowPrompt, WorkflowRunSummary, WorkflowTemplate } from '@waw/shared-types'
import { formatApiError, workflowsApi } from '../../services/api'
import { createLogger } from '../../shared/logger'
import { useWorkflowRunStore } from '../../stores/workflow-run.store'

const log = createLogger('slash.workflow')

export type WorkflowSlashAction =
  | { action: 'open' }
  | { action: 'list' }
  | { action: 'status'; runId?: string }
  | { action: 'run'; target: string }
  | { action: 'stop'; runId?: string }
  | { action: 'save'; name: string; description: string; promptJson?: string }

export interface WorkflowSlashContext {
  sessionId: string | null
}

function formatRun(run: WorkflowRunSummary): string {
  const prog = run.progress != null ? ` · ${run.progress.done}/${run.progress.total}` : ''
  const err = run.error ? `\n错误：${run.error}` : ''
  return `run ${run.id}\n状态：${run.status}${prog} · sandbox=${run.sandboxMode}${err}`
}

function findTemplate(list: WorkflowTemplate[], target: string): WorkflowTemplate | undefined {
  const t = target.trim()
  if (!t) return undefined
  return list.find((x) => x.id === t) ?? list.find((x) => x.name === t)
}

function parsePromptJson(raw: string): WorkflowPrompt {
  const parsed = JSON.parse(raw) as unknown
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('prompt 必须是 JSON 对象')
  }
  return parsed as WorkflowPrompt
}

/** 执行 /workflow 子命令（调用 workflowsApi）。返回给用户看的短消息。 */
export async function executeWorkflowSlash(
  action: WorkflowSlashAction,
  ctx: WorkflowSlashContext,
): Promise<{ notice: string; openPanel?: 'workflows' }> {
  log.info('execute', { action: action.action, sessionId: ctx.sessionId })

  switch (action.action) {
    case 'open':
      return { notice: '已打开工作流页', openPanel: 'workflows' }

    case 'list': {
      const list = await workflowsApi.listTemplates()
      if (list.length === 0)
        return { notice: '暂无已保存模板。可用 /workflow save <名称> {promptJSON} 创建。' }
      const lines = list.map((t) => `- ${t.name} (${t.id.slice(0, 8)}…)`)
      return { notice: `工作流模板（${list.length}）\n${lines.join('\n')}` }
    }

    case 'status': {
      const runId =
        action.runId?.trim() ||
        (ctx.sessionId ? useWorkflowRunStore.getState().activeBySession[ctx.sessionId] : undefined)
      if (!runId) {
        return { notice: '当前会话无活跃 Run。用法: /workflow status [runId]' }
      }
      const run = await workflowsApi.getRun(runId)
      return { notice: formatRun(run) }
    }

    case 'run': {
      const sid = ctx.sessionId?.trim()
      if (!sid) throw new Error('无当前会话，无法提交工作流 Run')
      const target = action.target.trim()
      if (!target) throw new Error('用法: /workflow run <模板名|模板id|{promptJSON}>')

      let prompt: WorkflowPrompt
      if (target.startsWith('{')) {
        prompt = parsePromptJson(target)
      } else {
        const list = await workflowsApi.listTemplates()
        const tpl = findTemplate(list, target)
        if (!tpl) throw new Error(`未找到模板「${target}」。先 /workflow list`)
        prompt = tpl.prompt
      }

      const created = await workflowsApi.createRun({ sessionId: sid, prompt })
      useWorkflowRunStore.getState().setActiveRunId(sid, created.id)
      return {
        notice: `已提交并绑定当前会话\n${formatRun(created)}`,
      }
    }

    case 'stop': {
      const runId =
        action.runId?.trim() ||
        (ctx.sessionId ? useWorkflowRunStore.getState().activeBySession[ctx.sessionId] : undefined)
      if (!runId) throw new Error('无活跃 Run。用法: /workflow stop [runId]')
      const run = await workflowsApi.cancelRun(runId)
      return { notice: `已请求取消\n${formatRun(run)}` }
    }

    case 'save': {
      if (action.promptJson) {
        const prompt = parsePromptJson(action.promptJson)
        const created = await workflowsApi.createTemplate({
          name: action.name,
          description: action.description,
          prompt,
        })
        return { notice: `已保存模板「${created.name}」(${created.id})` }
      }
      return {
        notice: '请在工作流页粘贴 prompt JSON，或使用: /workflow save <名称> {promptJSON}',
        openPanel: 'workflows',
      }
    }

    default: {
      const _exhaustive: never = action
      void _exhaustive
      throw new Error('unknown workflow action')
    }
  }
}

export function workflowSlashErrorMessage(err: unknown): string {
  return formatApiError(err)
}
