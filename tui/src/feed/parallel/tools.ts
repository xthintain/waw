// feed/parallel/tools.ts — the child's contract with its host.
//
// These tools are registered once, but the composition only advertises them to
// a parallel run. Every handler re-checks that its caller IS a child: a resumed
// history or a hand-built request must not be able to read the parent's work.
import type { ToolRegistry } from '../../agent/tool-registry.js'
import { jsonResult, textResult } from '../../agent/tools/_result.js'
import type { ParallelCoordinator } from './coordinator.js'

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((entry) => String(entry)).filter(Boolean)
}

export function registerParallelTools(
  registry: ToolRegistry,
  coordinator: ParallelCoordinator,
): void {
  registry.upsert(
    {
      name: 'parallel::context',
      description:
        '读取主会话正在进行的工作（当前请求、计划、最近工具、已改动文件、后台任务、锁），用于评估并行任务是否会冲突。只返回有界摘要，不返回主会话对话全文。',
      inputSchema: { type: 'object', properties: {} },
      usage: '并行子会话第一步必须调用。',
      source: 'builtin',
      category: 'parallel',
    },
    async (_args, ctx) => {
      if (!ctx.sessionId || !coordinator.childFor(ctx.sessionId)) {
        return textResult('parallel::context is only available inside a parallel session', true)
      }
      const snapshot = await coordinator.context(ctx.sessionId)
      return snapshot ? jsonResult(snapshot) : textResult('parent session is not loaded', true)
    },
  )

  registry.upsert(
    {
      name: 'parallel::conflict_check',
      description:
        '评估计划读写的文件/资源是否与主会话或其它并行会话冲突。返回 conflicts 与 safeToProceed；有冲突时不要直接开写。',
      inputSchema: {
        type: 'object',
        properties: {
          files: {
            type: 'array',
            items: { type: 'string' },
            description: '计划读/写的文件（相对工作区或绝对路径）',
          },
          resources: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：port:3000 / db:main / toolchain 等资源',
          },
          mode: { type: 'string', enum: ['read', 'write'], description: '默认 write' },
        },
        required: ['files'],
      },
      usage: '并行子会话第二步必须调用；写文件前再调用一次。',
      source: 'builtin',
      category: 'parallel',
    },
    async (args, ctx) => {
      if (!ctx.sessionId || !coordinator.childFor(ctx.sessionId)) {
        return textResult(
          'parallel::conflict_check is only available inside a parallel session',
          true,
        )
      }
      const result = await coordinator.conflictCheck(
        ctx.sessionId,
        strings(args.files),
        strings(args.resources),
      )
      return jsonResult(result)
    },
  )

  registry.upsert(
    {
      name: 'parallel::claim',
      description:
        '声明本子会话即将使用的文件/资源（带 TTL）。主会话优先，可能被抢占；声明被撤销后会收到冲突通知，必须重新读取文件。',
      inputSchema: {
        type: 'object',
        properties: {
          files: { type: 'array', items: { type: 'string' } },
          resources: { type: 'array', items: { type: 'string' } },
          ttlMs: { type: 'number', description: '声明有效期，默认 15 分钟' },
        },
      },
      usage: '写文件前调用；长任务中途可再次调用续租。',
      source: 'builtin',
      category: 'parallel',
    },
    async (args, ctx) => {
      if (!ctx.sessionId || !coordinator.childFor(ctx.sessionId)) {
        return textResult('parallel::claim is only available inside a parallel session', true)
      }
      const ttl = typeof args.ttlMs === 'number' && args.ttlMs > 0 ? args.ttlMs : undefined
      const result = await coordinator.claim(
        ctx.sessionId,
        strings(args.files),
        strings(args.resources),
        ttl,
      )
      return jsonResult(result, !result.granted)
    },
  )

  registry.upsert(
    {
      name: 'parallel::release',
      description: '释放本子会话的文件/资源声明。省略 leaseId 时释放全部。',
      inputSchema: {
        type: 'object',
        properties: { leaseId: { type: 'string' } },
      },
      usage: '提前结束一段写入时调用；finish 时也会自动释放。',
      source: 'builtin',
      category: 'parallel',
    },
    async (args, ctx) => {
      if (!ctx.sessionId || !coordinator.childFor(ctx.sessionId)) {
        return textResult('parallel::release is only available inside a parallel session', true)
      }
      return jsonResult(
        coordinator.release(
          ctx.sessionId,
          typeof args.leaseId === 'string' ? args.leaseId : undefined,
        ),
      )
    },
  )

  registry.upsert(
    {
      name: 'parallel::finish',
      description:
        '提交并行子会话的结构化结果。必须包含 summary；files 只用于补充说明，真实改动以运行时记录为准。调用后本轮任务即视为完成。',
      inputSchema: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: '完成了什么（≤600 字）' },
          files: {
            type: 'array',
            items: {
              type: 'object',
              properties: { path: { type: 'string' }, note: { type: 'string' } },
              required: ['path'],
            },
          },
          verification: { type: 'string', description: '跑过的验证及结果' },
          conflicts: { type: 'string', description: '冲突及处理方式' },
          remaining: { type: 'string', description: '遗留问题' },
        },
        required: ['summary'],
      },
      usage: '任务完成或失败时必须调用；只写正文不算完成。',
      source: 'builtin',
      category: 'parallel',
    },
    async (args, ctx) => {
      if (!ctx.sessionId || !coordinator.childFor(ctx.sessionId)) {
        return textResult('parallel::finish is only available inside a parallel session', true)
      }
      const files = Array.isArray(args.files)
        ? (args.files as Array<{ path?: unknown; note?: unknown }>)
            .filter((file) => file && typeof file.path === 'string')
            .map((file) => ({
              path: String(file.path),
              ...(typeof file.note === 'string' ? { note: file.note } : {}),
            }))
        : undefined
      const result = coordinator.finish(ctx.sessionId, {
        ...(typeof args.summary === 'string' ? { summary: args.summary } : {}),
        ...(files ? { files } : {}),
        ...(typeof args.verification === 'string' ? { verification: args.verification } : {}),
        ...(typeof args.conflicts === 'string' ? { conflicts: args.conflicts } : {}),
        ...(typeof args.remaining === 'string' ? { remaining: args.remaining } : {}),
      })
      return result.ok
        ? jsonResult({ ok: true, message: 'result recorded; finish the turn with a short note' })
        : textResult(result.message ?? 'finish failed', true)
    },
  )

  registry.upsert(
    {
      name: 'parallel::status',
      description: '只读返回本并行子会话的状态、声明与最近冲突。',
      inputSchema: { type: 'object', properties: {} },
      usage: '判断是否被主会话抢占或仍在等待锁。',
      source: 'builtin',
      category: 'parallel',
    },
    async (_args, ctx) => {
      const task = coordinator.taskFor(ctx.sessionId)
      if (!task) return textResult('not a parallel session', true)
      return jsonResult(task)
    },
  )
}
