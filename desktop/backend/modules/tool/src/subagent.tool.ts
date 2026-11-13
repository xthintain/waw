// subagent：内置工具（族系 cmd::subagent）。主 agent 派发隔离子 agent（复用 AgentRunner），支持多任务并发、工具面、资源隔离、后台运行。
// 子 agent 隔离运行：不入主会话 memory/history，进度由返回结果回传主 agent。
// 后台模式（background:true）：派发后立即返回 runId，异步跑任务，结果写内存 store；用 action=status/wait + runId 查询。
// 后台完成回调（onWake）：后台任务跑完后，除写 store 外，经 subagent-wake-bus 广播给 gateway，
// gateway 决定：该会话有活跃 run → 入队插队合并；无活跃 run → 直接起新 run 续跑（自动唤醒主对话）。
import { randomUUID } from 'node:crypto'
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import type { AgentRunner } from '@desktop/agent/agent-runner'
import type { PluginHubService } from '@desktop/plugin/hub/plugin-hub.service'
import type { WorkspaceSettingsService } from '@desktop/settings/workspace-settings.service'
import { RunToolSurface } from './run-tool-surface'
import { buildAgentSystemPrompt } from '@desktop/agent/build-agent-system-prompt'
import { SUBAGENT_MAX_ROUNDS, SUBAGENT_SYSTEM_NOTE } from '@desktop/agent/subagent-limits'
import { layerLogger } from '@desktop/shared/logger'
import type { SubagentWakePayload } from '@desktop/agent/subagent-wake-bus'
import type { LlmHubService } from '@desktop/llm-hub/llm-hub.service'
import type { LlmMessage } from '@desktop/llm-hub/llm-provider'

const log = layerLogger('subagent-tool', 'tool', 'basic')

export interface SubagentTask {
  id?: string
  prompt: string
  system?: string
  modelId?: string
}

export interface SubagentToolDeps {
  runner: AgentRunner
  tools: ToolRegistry
  pluginHub: PluginHubService
  settings: WorkspaceSettingsService
  userId?: string
  sessionId?: string
  llmHub?: LlmHubService
  /** 后台完成回调：结果已写入 store 后触发（自动唤醒主对话续跑）。可选。 */
  onWake?: (payload: SubagentWakePayload) => void
  /** 资源隔离（可选） */
  resources?: {
    memoryMb?: number
    cpuShares?: number
    cgroupPath?: string
    systemdSlice?: string
    network?: 'allow' | 'deny'
  }
}

export interface SubagentResult {
  id: string
  ok: boolean
  text?: string
  error?: string
  /** The child finished without text; `text` says how far it got. */
  empty?: boolean
  toolCalls?: number
}

/** 后台任务记录 */
interface BackgroundRun {
  runId: string
  status: 'running' | 'done' | 'error'
  results?: SubagentResult[]
  error?: string
  submittedAt: number
  finishedAt?: number
}

/** 后台任务 store（进程内内存；TTL 清理）。 */
class BackgroundStore {
  private readonly runs = new Map<string, BackgroundRun>()
  constructor(private readonly ttlMs = 10 * 60 * 1000) {}

  put(runId: string, run: BackgroundRun): void {
    this.runs.set(runId, run)
  }
  get(runId: string): BackgroundRun | undefined {
    const r = this.runs.get(runId)
    if (!r) return undefined
    if (r.finishedAt && Date.now() - r.finishedAt > this.ttlMs) {
      this.runs.delete(runId)
      return undefined
    }
    return r
  }
  /** 清理过期记录（定时/惰性）。 */
  sweep(): void {
    const now = Date.now()
    for (const [k, r] of this.runs) {
      if (r.finishedAt && now - r.finishedAt > this.ttlMs) this.runs.delete(k)
    }
  }
}

function ok(data: unknown): CallToolResult {
  return {
    content: [
      { type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) },
    ],
  }
}

function fail(msg: string): CallToolResult {
  return { content: [{ type: 'text', text: msg }], isError: true }
}

/** 单任务：用 AgentRunner 跑隔离子 agent。 */
async function runOne(
  deps: SubagentToolDeps,
  task: SubagentTask,
  signal: AbortSignal,
  inheritedHubModelId?: string,
): Promise<SubagentResult> {
  const id = task.id ?? 'sub'
  log.info({ event: 'subagent.run_one.start', taskId: id })
  const t0 = Date.now()
  const surface = new RunToolSurface(deps.tools)
  surface.disable('session::set_title')
  // No human is attached to a child: ask_human would wait for an answer that
  // never comes — the caller only consumes token/tool_call/done — and burn the
  // child's rounds. Same rule as the TUI runtime.
  surface.disable('misc::ask_human')
  const baseSystem = await buildAgentSystemPrompt({
    registry: deps.tools,
    toolSurface: surface,
    // The parent's own system prompt may still tell the child to ask a human,
    // and the cap contract is invisible until the tools vanish.
    extraSystem: [task.system?.trim(), SUBAGENT_SYSTEM_NOTE].filter(Boolean).join('\n\n'),
  })
  const isolatedSessionId = `subagent:${id}:${randomUUID()}`
  let hubModelId: string | undefined
  if (deps.llmHub) {
    const resolved = await deps.llmHub.resolveHubModelRef(task.modelId || inheritedHubModelId)
    if (task.modelId?.trim() && !resolved) {
      const msg = `未知 modelId「${task.modelId}」。先调用 llm::list_models，用返回的 id 填 task.modelId。`
      log.warn({ event: 'subagent.run_one.failed', taskId: id, err: msg }, 'subagent unknown model')
      return { id, ok: false, error: msg }
    }
    hubModelId = resolved ?? undefined
  } else {
    hubModelId = task.modelId?.trim() || inheritedHubModelId
  }
  let text = ''
  let toolCalls = 0
  let endReason: string | undefined
  let lastMessages: LlmMessage[] = []
  try {
    for await (const ev of deps.runner.run({
      input: task.prompt,
      history: [],
      requestId: `subagent-${id}-${Date.now()}`,
      sessionId: isolatedSessionId,
      userId: deps.userId,
      signal,
      tools: () => surface.toOpenAiTools(),
      toolSurface: surface,
      sandboxRoot: deps.resources?.cgroupPath,
      cgroupPath: deps.resources?.cgroupPath,
      systemdSlice: deps.resources?.systemdSlice,
      maxRounds: SUBAGENT_MAX_ROUNDS,
      onMessagesUpdate: (msgs) => {
        lastMessages = msgs
      },
      llmOptions: {
        hubModelId,
        systemPrompt: baseSystem,
      },
    })) {
      if (ev.type === 'token') text += (ev as { text: string }).text
      else if (ev.type === 'tool_call') toolCalls++
      else if (ev.type === 'done') endReason = (ev as { reason?: string }).reason
      else if (ev.type === 'error') throw new Error((ev as { message: string }).message)
    }
    const fallback = lastAssistantText(lastMessages)
    const trimmed = text.trim() || fallback
    // An empty child must say how far it got: the parent otherwise only sees
    // "ok, no text" and retries the same dispatch.
    const out =
      trimmed || `(空回复: ${toolCalls} 次工具调用${endReason ? `, 结束原因 ${endReason}` : ''})`
    log.info({
      event: 'subagent.run_one.done',
      taskId: id,
      ms: Date.now() - t0,
      ok: true,
      hubModelId,
      textLen: out.length,
      toolCalls,
      ...(trimmed ? {} : { empty: true, endReason }),
    })
    return {
      id,
      ok: true,
      text: out,
      toolCalls,
      ...(trimmed ? {} : { empty: true }),
    }
  } catch (err) {
    log.warn(
      {
        event: 'subagent.run_one.failed',
        taskId: id,
        ms: Date.now() - t0,
        err: err instanceof Error ? err.message : String(err),
      },
      'subagent run_one failed',
    )
    return { id, ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function lastAssistantText(messages: LlmMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role === 'assistant' && m.content?.trim()) return m.content.trim()
  }
  return ''
}

/** 并发限流执行。 */
async function runWithConcurrency(
  deps: SubagentToolDeps,
  tasks: SubagentTask[],
  concurrency: number,
  signal: AbortSignal,
  inheritedHubModelId?: string,
): Promise<SubagentResult[]> {
  const results: SubagentResult[] = new Array(tasks.length)
  let idx = 0
  const worker = async (): Promise<void> => {
    while (idx < tasks.length) {
      const i = idx++
      results[i] = await runOne(deps, tasks[i]!, signal, inheritedHubModelId)
    }
  }
  const n = Math.max(1, Math.min(concurrency, tasks.length))
  await Promise.all(Array.from({ length: n }, worker))
  return results
}

export const subagentTool: ToolDefinition = {
  name: 'cmd::subagent',
  category: 'cmd',
  description:
    '派发一个或多个隔离子 agent 执行子任务（复用 AgentRunner，子 agent 可用工具）。task.modelId 填 llm::list_models 返回的 Hub id（或上游模型名）。支持并发：传 tasks 数组并行执行；单个用 task。子 agent 隔离运行，不入主会话。子 agent 轮数上限固定 100 轮（到上限时工具会关闭，会再要求它用已有信息输出总结）；子 agent 没有人工通道（misc::ask_human 不可用），需要用户确认的问题让它写进总结。background:true 后台派发（立即返回 runId，稍后用 action=status/wait 查询）；action=status|wait + runId 读后台结果。后台任务完成后会自动唤醒主对话续跑（无需手动轮询）。',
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
          },
          required: ['prompt'],
        },
      },
      concurrency: { type: 'number', description: '并发数（默认并行全部）' },
      memoryMb: { type: 'number', description: '资源：内存上限 MB（可选）' },
      timeoutSec: { type: 'number', description: '资源：超时秒（可选）' },
      background: { type: 'boolean', description: 'true 则后台派发，立即返回 runId' },
      runId: { type: 'string', description: 'status/wait 查询用：后台任务 id' },
    },
    required: [],
  },
  usage:
    '派发隔离子 agent。派发前用 llm::list_models 取模型 Hub id，写入 task.modelId。未指定则继承本轮主对话模型。background:true 后台派发（立即返回 runId，完成后自动唤醒主对话）。',
  source: 'builtin',
}

export function createSubagentHandler(
  deps: SubagentToolDeps,
  store: BackgroundStore = new BackgroundStore(),
): ToolHandler {
  const parseTasks = (args: Record<string, unknown>): SubagentTask[] => {
    const tasks: SubagentTask[] = []
    if (Array.isArray(args.tasks)) {
      for (const t of args.tasks as Array<Record<string, unknown>>) {
        const prompt = String(t?.prompt ?? '').trim()
        if (prompt) {
          tasks.push({
            id: t?.id ? String(t.id) : undefined,
            prompt,
            system: t?.system ? String(t.system) : undefined,
            modelId: t?.modelId ? String(t.modelId) : undefined,
          })
        }
      }
    }
    if (typeof args.task === 'object' && args.task) {
      const t = args.task as Record<string, unknown>
      const prompt = String(t?.prompt ?? '').trim()
      if (prompt) {
        tasks.push({
          id: t?.id ? String(t.id) : undefined,
          prompt,
          system: t?.system ? String(t.system) : undefined,
          modelId: t?.modelId ? String(t.modelId) : undefined,
        })
      }
    }
    return tasks
  }

  const buildDeps = (
    args: Record<string, unknown>,
    ctx: Parameters<ToolHandler>[1],
  ): SubagentToolDeps => {
    store.sweep()
    return {
      ...deps,
      userId: deps.userId ?? ctx.userId,
      sessionId: deps.sessionId ?? ctx.sessionId,
      resources: {
        memoryMb: typeof args.memoryMb === 'number' ? args.memoryMb : undefined,
        cgroupPath: ctx.cgroupPath,
        systemdSlice: ctx.systemdSlice,
      },
    }
  }

  return async (args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    const action = String(args.action ?? 'run').trim() || 'run'
    log.info(
      {
        requestId,
        event: 'subagent.start',
        action,
        background: args.background === true,
        count: Array.isArray(args.tasks) ? args.tasks.length : args.task ? 1 : 0,
      },
      'cmd::subagent start',
    )
    const t0 = Date.now()

    // status/wait：读后台 store
    if (action === 'status' || action === 'wait') {
      const runId = String(args.runId ?? '').trim()
      if (!runId) return fail('subagent status/wait: runId required')
      const run = store.get(runId)
      if (!run) {
        log.info(
          {
            requestId,
            event: 'subagent.done',
            ms: Date.now() - t0,
            action,
            runId,
            status: 'not_found',
          },
          'cmd::subagent done',
        )
        return ok({ action, runId, status: 'not_found' })
      }
      if (action === 'wait' && run.status === 'running') {
        // 轮询等待（最多 ~50s）
        const deadline = Date.now() + 50_000
        while (Date.now() < deadline && run.status === 'running') {
          await new Promise((r) => setTimeout(r, 300))
        }
        store.sweep()
      }
      log.info(
        {
          requestId,
          event: 'subagent.done',
          ms: Date.now() - t0,
          action,
          runId,
          status: run.status,
        },
        'cmd::subagent done',
      )
      return ok({ action, runId, status: run.status, results: run.results, error: run.error })
    }

    // action=run（默认）：解析任务并派发
    const tasks = parseTasks(args)
    if (tasks.length === 0) return fail('subagent: 至少需要一个 task.prompt 或 tasks[]')
    const concurrency =
      typeof args.concurrency === 'number' && args.concurrency > 0 ? args.concurrency : tasks.length

    const subDeps = buildDeps(args, ctx)
    const background = args.background === true

    /** 后台任务完成：写 store 后触发 onWake（用本次调用的 subDeps.userId/sessionId）。 */
    const settleBackground = (
      run: BackgroundRun,
      results?: SubagentResult[],
      error?: string,
    ): void => {
      run.status = error ? 'error' : 'done'
      run.results = results
      run.error = error
      run.finishedAt = Date.now()
      store.sweep()
      if (deps.onWake) {
        try {
          deps.onWake({
            userId: subDeps.userId ?? '',
            sessionId: subDeps.sessionId ?? '',
            runId: run.runId,
            results: results ?? [],
            submittedAt: run.submittedAt,
            finishedAt: run.finishedAt,
          })
        } catch (err) {
          log.warn(
            {
              runId: run.runId,
              err: err instanceof Error ? err.message : String(err),
              event: 'subagent.onwake.failed',
            },
            'subagent onWake callback failed',
          )
        }
      }
    }

    if (!background) {
      try {
        const results = await runWithConcurrency(
          subDeps,
          tasks,
          concurrency,
          ctx.signal,
          ctx.hubModelId,
        )
        log.info(
          { requestId, event: 'subagent.done', ms: Date.now() - t0, action, count: results.length },
          'cmd::subagent done',
        )
        return ok({ count: results.length, results })
      } catch (err) {
        log.error(
          {
            requestId,
            event: 'subagent.failed',
            ms: Date.now() - t0,
            action,
            err: err instanceof Error ? err.message : String(err),
          },
          'cmd::subagent failed',
        )
        return fail(`subagent 失败: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    // 后台派发：独立 AbortController，不随主 request 取消
    const runId = randomUUID()
    const abort = new AbortController()
    const run: BackgroundRun = {
      runId,
      status: 'running',
      submittedAt: Date.now(),
    }
    store.put(runId, run)
    void runWithConcurrency(subDeps, tasks, concurrency, abort.signal, ctx.hubModelId)
      .then((results) => settleBackground(run, results))
      .catch((err) =>
        settleBackground(run, undefined, err instanceof Error ? err.message : String(err)),
      )
    log.info(
      {
        requestId,
        event: 'subagent.done',
        ms: Date.now() - t0,
        action,
        background: true,
        runId,
        count: tasks.length,
      },
      'cmd::subagent background submitted',
    )
    return ok({ action: 'run', background: true, runId, submitted: true, count: tasks.length })
  }
}

export function registerSubagentTool(registry: ToolRegistry, deps: SubagentToolDeps): void {
  registry.register(
    {
      ...subagentTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    createSubagentHandler(deps),
  )
}
