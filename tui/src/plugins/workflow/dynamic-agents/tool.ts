/**
 * `agent::dispatch`: the one tool a DynamicAgents run injects into its own children.
 *
 * WHY IT IS NOT A REGISTERED TOOL
 *
 * It only means something inside one run: it reaches a pool of dynamic nodes
 * that exists for that run alone. Registering it in the shared catalogue would
 * advertise a tool that refuses everywhere else, and would let a main
 * conversation (or a concurrent run) dispatch into a pool it does not own.
 * `BundledNestedInput.extraTools` puts it on the child's own surface instead.
 */
import { jsonResult, textResult } from '../../../agent/tools/_result.js'
import type { ToolDefinition } from '../../../agent/types.js'
import type { BundledNestedLocalTool } from '../../../plugin/bundled.js'

export const DISPATCH_TOOL_NAME = 'agent::dispatch'

export interface DispatchLimits {
  maxConcurrent: number
  maxNodes: number
  maxDepth: number
  waitTimeoutSec: number
}

export type DynamicNodeState = 'queued' | 'blocked' | 'running' | 'completed' | 'failed' | 'skipped'

export interface DynamicNodeView {
  id: string
  /** Progress parent: the workflow node for depth-1 nodes, else the dispatching node. */
  parentId: string
  depth: number
  title?: string
  state: DynamicNodeState
  attempts: number
  text?: string
  error?: string
  /** Nodes that must finish before this one may start (may be empty). */
  dependsOn?: string[]
}

export interface DynamicCounts {
  total: number
  completed: number
  failed: number
  skipped: number
  running: number
  queued: number
}

export interface DispatchTask {
  id?: string
  title?: string
  prompt: string
  system?: string
  /**
   * Optional dependencies: ids that must complete before this node starts.
   * They must already be dispatched, or appear EARLIER in the same batch —
   * that single rule is what makes cycles and self-dependencies impossible.
   */
  dependsOn?: string[]
}

export type DispatchResult =
  | { ok: true; accepted: string[]; queued: number; running: number; limits: DispatchLimits }
  | { ok: false; error: string }

/** What the tool needs from the pool that owns the nodes. */
export interface DispatchPoolPort {
  readonly limits: DispatchLimits
  dispatch(tasks: DispatchTask[], fromDepth: number, ownerId: string): DispatchResult
  wait(
    ownerId: string,
    ids: string[] | undefined,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<{ settled: boolean; nodes: DynamicNodeView[]; counts: DynamicCounts }>
  snapshot(): { counts: DynamicCounts; nodes: DynamicNodeView[] }
}

function parseDispatchTasks(args: Record<string, unknown>): {
  tasks: DispatchTask[]
  invalid: number
} {
  const tasks: DispatchTask[] = []
  let invalid = 0
  const push = (raw: unknown): void => {
    if (raw === undefined || raw === null) return
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      invalid += 1
      return
    }
    const t = raw as Record<string, unknown>
    const prompt = typeof t.prompt === 'string' ? t.prompt.trim() : ''
    if (!prompt) {
      invalid += 1
      return
    }
    const rawDeps = t.dependsOn ?? t.depends_on
    const dependsOn = Array.isArray(rawDeps)
      ? [
          ...new Set(
            rawDeps
              .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
              .map((v) => v.trim()),
          ),
        ]
      : []
    tasks.push({
      ...(typeof t.id === 'string' && t.id.trim() ? { id: t.id.trim() } : {}),
      ...(typeof t.title === 'string' && t.title.trim() ? { title: t.title.trim() } : {}),
      prompt,
      ...(typeof t.system === 'string' && t.system.trim() ? { system: t.system.trim() } : {}),
      ...(dependsOn.length > 0 ? { dependsOn } : {}),
    })
  }
  push(args.task)
  if (Array.isArray(args.tasks)) {
    for (const item of args.tasks) push(item)
  } else if (args.tasks !== undefined && args.tasks !== null) {
    invalid += 1
  }
  return { tasks, invalid }
}

export function dispatchToolDefinition(limits: DispatchLimits): ToolDefinition {
  const { maxConcurrent, maxNodes, maxDepth, waitTimeoutSec } = limits
  return {
    name: DISPATCH_TOOL_NAME,
    category: 'workflow',
    source: 'builtin',
    description:
      '在本次工作流运行内下发动态子 Agent（隔离执行，不继承当前上下文）。' +
      `action=dispatch（默认）提交任务并立即返回（不阻塞）；action=wait 等结果（单次上限 ${waitTimeoutSec}s）；action=status 看节点与计数。` +
      `上限：并发 ${maxConcurrent}、总数 ${maxNodes}、层级 ${maxDepth}（当前可再下发的层数由调用位置决定）。`,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['dispatch', 'wait', 'status'],
          description: 'dispatch（默认）下发；wait 等待；status 查看当前节点与计数',
        },
        task: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '可选：自定义节点 id（缺省自动生成）' },
            title: { type: 'string', description: '可选：进度行显示名' },
            prompt: { type: 'string', description: '子 Agent 的提示词（必填）' },
            system: { type: 'string', description: '可选：追加到子 Agent system prompt 的指令' },
            dependsOn: {
              type: 'array',
              items: { type: 'string' },
              description:
                '可选：必须先完成的节点 id（已提交的节点，或本批中排在前面的节点）；依赖失败时本节点记为 skipped 并写明原因',
            },
          },
          required: ['prompt'],
        },
        tasks: {
          type: 'array',
          description: '一次下发多个子 Agent（并发执行，受并发上限约束；可用 dependsOn 串联先后）',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              prompt: { type: 'string' },
              system: { type: 'string' },
              dependsOn: { type: 'array', items: { type: 'string' } },
            },
            required: ['prompt'],
          },
        },
        ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'wait 用：只等这些节点；省略 = 等本次下发的全部后代节点',
        },
        timeoutMs: {
          type: 'number',
          description: `wait 用：单次等待毫秒上限（不超过 ${waitTimeoutSec * 1000}）`,
        },
      },
      required: [],
    },
    usage:
      '下发动态子 Agent 后立刻拿到 accepted/queued/running，不阻塞；要结果再 action=wait（可带 ids）。task/tasks 可带 dependsOn 让节点等前置节点完成后再开始（依赖失败则该节点 skipped 并写明原因）；依赖只能指向已提交的节点或本批排在前面的节点。超限（并发/总数/层级）返回错误与原因，不会静默丢弃。',
  }
}

export function createDispatchTool(
  port: DispatchPoolPort,
  fromDepth: number,
  ownerId: string,
): BundledNestedLocalTool {
  const limits = port.limits
  return {
    definition: dispatchToolDefinition(limits),
    handler: async (args, ctx) => {
      const action = String(args.action ?? 'dispatch').trim() || 'dispatch'
      if (action === 'status') {
        return jsonResult({ action: 'status', ...port.snapshot(), limits })
      }
      if (action === 'wait') {
        const ids = Array.isArray(args.ids)
          ? args.ids
              .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
              .map((v) => v.trim())
          : undefined
        const cap = limits.waitTimeoutSec * 1000
        const asked =
          typeof args.timeoutMs === 'number' &&
          Number.isFinite(args.timeoutMs) &&
          args.timeoutMs > 0
            ? args.timeoutMs
            : cap
        const res = await port.wait(
          ownerId,
          ids && ids.length > 0 ? ids : undefined,
          Math.min(asked, cap),
          ctx.signal,
        )
        return jsonResult({ action: 'wait', ...res, limits })
      }
      if (action !== 'dispatch') {
        return textResult(
          `agent::dispatch: 未知 action「${action}」（可用 dispatch / wait / status）`,
          true,
        )
      }
      const { tasks, invalid } = parseDispatchTasks(args)
      if (invalid > 0) {
        return textResult(`agent::dispatch: ${invalid} 个任务缺少 prompt 或不是对象`, true)
      }
      if (tasks.length === 0) {
        return textResult('agent::dispatch: 至少需要一个 task.prompt 或 tasks[]', true)
      }
      const out = port.dispatch(tasks, fromDepth, ownerId)
      if (!out.ok) return textResult(out.error, true)
      return jsonResult({ action: 'dispatch', ...out })
    },
  }
}
