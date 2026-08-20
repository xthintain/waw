// subagent：内置工具。主 agent 派发隔离子 agent（复用 AgentRunner），支持多任务并发、工具面、资源隔离。
// 子 agent 隔离运行：不入主会话 memory/history，进度由返回结果回传主 agent。
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import type { ToolHandler, ToolRegistry } from './tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids'
import type { AgentRunner } from '../../agents/agent-runner'
import type { PluginHubService } from '../plugin-hub/plugin-hub.service'
import type { WorkspaceSettingsService } from '../settings/workspace-settings.service'
import { RunToolSurface } from './run-tool-surface'
import { buildAgentSystemPrompt } from '../../agents/build-agent-system-prompt'

export interface SubagentTask {
  id?: string
  prompt: string
  system?: string
  modelId?: string
  maxRounds?: number
}

export interface SubagentToolDeps {
  runner: AgentRunner
  tools: ToolRegistry
  pluginHub: PluginHubService
  settings: WorkspaceSettingsService
  userId?: string
  sessionId?: string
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
): Promise<SubagentResult> {
  const id = task.id ?? 'sub'
  const surface = new RunToolSurface(deps.tools)
  const baseSystem = buildAgentSystemPrompt({
    registry: deps.tools,
    toolSurface: surface,
    extraSystem: task.system?.trim() || undefined,
  })
  let text = ''
  try {
    for await (const ev of deps.runner.run({
      input: task.prompt,
      history: [],
      requestId: `subagent-${id}-${Date.now()}`,
      sessionId: deps.sessionId ?? '',
      userId: deps.userId,
      signal,
      tools: () => surface.toOpenAiTools(),
      toolSurface: surface,
      sandboxRoot: deps.resources?.cgroupPath,
      cgroupPath: deps.resources?.cgroupPath,
      systemdSlice: deps.resources?.systemdSlice,
      maxRounds: task.maxRounds,
      llmOptions: {
        hubModelId: task.modelId,
        systemPrompt: baseSystem,
      },
    })) {
      if (ev.type === 'token') text += (ev as { text: string }).text
      else if (ev.type === 'error') throw new Error((ev as { message: string }).message)
    }
    return { id, ok: true, text: text.trim() || '(空回复)' }
  } catch (err) {
    return { id, ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** 并发限流执行。 */
async function runWithConcurrency(
  deps: SubagentToolDeps,
  tasks: SubagentTask[],
  concurrency: number,
  signal: AbortSignal,
): Promise<SubagentResult[]> {
  const results: SubagentResult[] = new Array(tasks.length)
  let idx = 0
  const worker = async (): Promise<void> => {
    while (idx < tasks.length) {
      const i = idx++
      results[i] = await runOne(deps, tasks[i]!, signal)
    }
  }
  const n = Math.max(1, Math.min(concurrency, tasks.length))
  await Promise.all(Array.from({ length: n }, worker))
  return results
}

export const subagentTool: ToolDefinition = {
  name: 'subagent',
  description:
    '派发一个或多个隔离子 agent 执行子任务（复用 AgentRunner，子 agent 可用工具）。支持并发：传 tasks 数组并行执行；单个用 task。子 agent 隔离运行，不入主会话。返回各子任务结果。',
  inputSchema: {
    type: 'object',
    properties: {
      task: {
        type: 'object',
        properties: {
          prompt: { type: 'string' },
          system: { type: 'string' },
          modelId: { type: 'string' },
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
            modelId: { type: 'string' },
            maxRounds: { type: 'number' },
          },
          required: ['prompt'],
        },
      },
      concurrency: { type: 'number', description: '并发数（默认并行全部）' },
      memoryMb: { type: 'number', description: '资源：内存上限 MB（可选）' },
      timeoutSec: { type: 'number', description: '资源：超时秒（可选）' },
    },
    required: [],
  },
  source: 'builtin',
}

export function createSubagentHandler(deps: SubagentToolDeps): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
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
            maxRounds: typeof t?.maxRounds === 'number' ? t.maxRounds : undefined,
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
          maxRounds: typeof t?.maxRounds === 'number' ? t.maxRounds : undefined,
        })
      }
    }
    if (tasks.length === 0) return fail('subagent: 至少需要一个 task.prompt 或 tasks[]')

    const concurrency =
      typeof args.concurrency === 'number' && args.concurrency > 0 ? args.concurrency : tasks.length

    const subDeps: SubagentToolDeps = {
      ...deps,
      userId: deps.userId ?? ctx.userId,
      sessionId: deps.sessionId ?? ctx.sessionId,
      resources: {
        memoryMb: typeof args.memoryMb === 'number' ? args.memoryMb : undefined,
        cgroupPath: ctx.cgroupPath,
        systemdSlice: ctx.systemdSlice,
      },
    }

    try {
      const results = await runWithConcurrency(subDeps, tasks, concurrency, ctx.signal)
      return ok({ count: results.length, results })
    } catch (err) {
      return fail(`subagent 失败: ${err instanceof Error ? err.message : String(err)}`)
    }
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
