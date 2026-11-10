/**
 * The `cmd::subagent` contract and its handler.
 *
 * Split from the plugin factory so the tool's shape can be read (and tested)
 * without building a kernel. The handler owns the ORCHESTRATION — batching,
 * background records, waiting — while the actual child run is the host's
 * `nested` primitive. Keeping that line sharp is what stops this file from
 * growing a second copy of the isolation rules.
 *
 * WHY BACKGROUND RUNS OUTLIVE THE CALL
 *
 * A `background: true` dispatch returns immediately and the work continues on its
 * own abort controller, so the parent's interrupt does not kill it. That matches
 * the web runtime, where a background subagent is a separate run rather than a
 * child of the turn that started it. Records are swept after ten idle minutes:
 * the result is for polling, not a durable artefact, and the child wrote nothing
 * to the conversation.
 */
import type { BundledNested } from '../../plugin/bundled.js'
import { jsonResult, textResult } from '../../agent/tools/_result.js'
import type { ToolDefinition, ToolHandler } from '../../agent/types.js'

export const SUBAGENT_TOOL_NAME = 'cmd::subagent'

export type SubagentTask = {
  id?: string
  prompt: string
  system?: string
  modelId?: string
  maxRounds?: number
}

export type SubagentResult = {
  id: string
  ok: boolean
  text?: string
  error?: string
  /** The child finished without text; `text` says how many rounds it burned. */
  empty?: boolean
  toolCalls?: number
}

type BackgroundRun = {
  runId: string
  status: 'running' | 'done' | 'error'
  results?: SubagentResult[]
  error?: string
  submittedAt: number
  finishedAt?: number
}

/** How long a finished background record survives for polling. */
const BG_TTL_MS = 10 * 60 * 1000

/** How long `action: wait` will block before returning the current status. */
const WAIT_CAP_MS = 50_000
const WAIT_POLL_MS = 300

function parseSubagentTasks(args: Record<string, unknown>): SubagentTask[] {
  const out: SubagentTask[] = []
  const one = args.task as Record<string, unknown> | undefined
  if (one && typeof one === 'object') {
    const prompt = String(one.prompt ?? '').trim()
    if (prompt) {
      out.push({
        ...(one.id ? { id: String(one.id) } : {}),
        prompt,
        ...(one.system ? { system: String(one.system) } : {}),
        ...(one.modelId ? { modelId: String(one.modelId) } : {}),
        ...(typeof one.maxRounds === 'number' ? { maxRounds: one.maxRounds } : {}),
      })
    }
  }
  if (Array.isArray(args.tasks)) {
    for (const raw of args.tasks) {
      const t = raw as Record<string, unknown>
      const prompt = String(t?.prompt ?? '').trim()
      if (!prompt) continue
      out.push({
        ...(t.id ? { id: String(t.id) } : {}),
        prompt,
        ...(t.system ? { system: String(t.system) } : {}),
        ...(t.modelId ? { modelId: String(t.modelId) } : {}),
        ...(typeof t.maxRounds === 'number' ? { maxRounds: t.maxRounds } : {}),
      })
    }
  }
  return out
}

async function runTasks(
  nested: BundledNested,
  tasks: SubagentTask[],
  concurrency: number,
  signal: AbortSignal,
  sessionId?: string,
): Promise<SubagentResult[]> {
  const results = new Array<SubagentResult>(tasks.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < tasks.length) {
      const i = next++
      const task = tasks[i]!
      const id = task.id ?? `sub-${i + 1}`
      if (signal.aborted) {
        results[i] = { id, ok: false, error: 'aborted' }
        continue
      }
      const out = await nested(
        {
          prompt: task.prompt,
          ...(sessionId ? { sessionId } : {}),
          system: task.system,
          modelId: task.modelId,
          maxRounds: task.maxRounds,
        },
        signal,
      )
      results[i] = {
        id,
        ok: out.ok,
        ...(out.text ? { text: out.text } : {}),
        ...(out.error ? { error: out.error } : {}),
        ...(out.empty ? { empty: true } : {}),
        ...(out.toolCalls !== undefined ? { toolCalls: out.toolCalls } : {}),
      }
    }
  }
  const n = Math.max(1, Math.min(concurrency, tasks.length))
  await Promise.all(Array.from({ length: n }, worker))
  return results
}

export function subagentDefinition(): ToolDefinition {
  return {
    name: SUBAGENT_TOOL_NAME,
    category: 'cmd',
    description:
      '派发一个或多个隔离子 agent 执行子任务（子 agent 使用与主对话相同的工具，独立历史）。task.modelId 仅支持当前 active 模型。支持并发：传 tasks 数组并行执行；单个用 task。子 agent 隔离运行，不入主会话、不写会话文件。background:true 后台派发（立即返回 runId，稍后用 action=status/wait 查询）；action=status|wait + runId 读后台结果。desktop 后台任务不自动唤醒主对话，请主动查询。desktop 在进程内运行，不提供 memoryMb/timeoutSec 资源配额；用 task.maxRounds 限制子 agent 轮数。',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['run', 'status', 'wait'],
          description: 'run（默认）派发；status 查询后台结果（非阻塞）；wait 等待后台完成并返回。',
        },
        task: {
          type: 'object',
          properties: {
            prompt: { type: 'string' },
            system: { type: 'string' },
            modelId: {
              type: 'string',
              description:
                'LLM Hub 模型条目 id（llm::list_models 的 id）。也可用上游 model 名。省略则继承主对话模型。',
            },
            maxRounds: { type: 'number' },
          },
          required: ['prompt'],
        },
        tasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              prompt: { type: 'string' },
              system: { type: 'string' },
              modelId: {
                type: 'string',
                description:
                  'LLM Hub 模型条目 id（llm::list_models 的 id）。也可用上游 model 名。省略则继承主对话模型。',
              },
              maxRounds: { type: 'number' },
            },
            required: ['prompt'],
          },
        },
        concurrency: { type: 'number', description: '并发数（默认并行全部）' },
        background: { type: 'boolean', description: 'true 则后台派发，立即返回 runId' },
        runId: { type: 'string', description: 'status/wait 查询用：后台任务 id' },
      },
      required: [],
    },
    usage:
      '派发隔离子 agent。未指定 modelId 则继承当前 active 模型；desktop 只支持 active 模型。background:true 后台派发（立即返回 runId），完成后用 action=status/wait 查询（不自动唤醒）。',
    source: 'builtin',
  }
}

export function subagentHandler(nested: BundledNested): ToolHandler {
  const backgroundRuns = new Map<string, BackgroundRun>()
  const sweepBackground = (): void => {
    const now = Date.now()
    for (const [id, run] of backgroundRuns) {
      if (run.finishedAt && now - run.finishedAt > BG_TTL_MS) backgroundRuns.delete(id)
    }
  }

  return async (args, ctx) => {
    const action = String(args.action ?? 'run').trim() || 'run'
    const runId = String(args.runId ?? '').trim()
    if (action === 'status' || action === 'wait') {
      if (!runId) return textResult('subagent status/wait: runId required', true)
      sweepBackground()
      let run = backgroundRuns.get(runId)
      if (!run) return jsonResult({ action, runId, status: 'not_found' })
      if (action === 'wait' && run.status === 'running') {
        const deadline = Date.now() + WAIT_CAP_MS
        while (Date.now() < deadline && run.status === 'running' && !ctx.signal.aborted) {
          await new Promise((r) => setTimeout(r, WAIT_POLL_MS))
        }
        run = backgroundRuns.get(runId)
      }
      if (!run) return jsonResult({ action, runId, status: 'not_found' })
      return jsonResult({
        action,
        runId,
        status: run.status,
        results: run.results,
        error: run.error,
      })
    }

    const tasks = parseSubagentTasks(args)
    if (tasks.length === 0) {
      return textResult('subagent: 至少需要一个 task.prompt 或 tasks[]', true)
    }
    const concurrency =
      typeof args.concurrency === 'number' && args.concurrency > 0 ? args.concurrency : tasks.length

    if (args.background === true) {
      // Background runs use their own controller so the parent run's abort
      // does not kill them (web behaves the same way).
      const id = crypto.randomUUID()
      const abort = new AbortController()
      const record: BackgroundRun = {
        runId: id,
        status: 'running',
        submittedAt: Date.now(),
      }
      backgroundRuns.set(id, record)
      void runTasks(nested, tasks, concurrency, abort.signal, ctx.sessionId)
        .then((results) => {
          record.status = results.every((r) => r.ok) ? 'done' : 'error'
          record.results = results
          record.finishedAt = Date.now()
          sweepBackground()
        })
        .catch((err) => {
          record.status = 'error'
          record.error = err instanceof Error ? err.message : String(err)
          record.finishedAt = Date.now()
        })
      return jsonResult({
        action: 'run',
        background: true,
        runId: id,
        submitted: true,
        count: tasks.length,
      })
    }

    try {
      const results = await runTasks(nested, tasks, concurrency, ctx.signal, ctx.sessionId)
      return jsonResult({ count: results.length, results })
    } catch (err) {
      return textResult(`subagent 失败: ${err instanceof Error ? err.message : String(err)}`, true)
    }
  }
}
