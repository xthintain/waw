/**
 * 并行实现运行的调度器。
 *
 * 一次运行只独占自己的一份 `entries`；每变一步就把 `DesignExecution` 交给
 * service 落盘（节点状态由 service 统一映射），所以桌面副栏、模型工具与磁盘
 * 看到的始终是同一个状态。
 *
 * 调度是就绪池：依赖全部满足的节点才能派发，`maxConcurrent` 封顶；任一节点
 * 完成就唤醒循环，重新计算就绪集——「依赖完成即派发新 agent」就是这一步。
 * 依赖失败向传递闭包扩散成 blocked，不派发、不消耗 agent。
 *
 * 没有进程隔离：nested 都是同一进程里的隔离子 run。取消靠调用方给的
 * AbortSignal；已经派出去的 nested 会收到同一个信号。
 */
import type {
  DesignExecution,
  DesignExecutionEntry,
  DesignNode,
  DesignTree,
} from '@waw/shared-types'
import type { BundledNested } from '../../../plugin/bundled.js'
import {
  countStates,
  isSettled,
  markFailed,
  markStarted,
  markSucceeded,
  propagateBlocked,
  readyEntries,
} from './machine.js'
import {
  IMPLEMENT_SYSTEM,
  INTEGRATE_SYSTEM,
  implementPrompt,
  integrationPrompt,
  parseIntegrationReport,
  parseNodeReport,
  type ImplementationDependency,
  type NodeReport,
} from './prompt.js'

const MAX_CONCURRENT_LIMIT = 6
const NOTE_MAX = 600

export interface DesignExecutionRunInput {
  execution: DesignExecution
  /** Tree snapshot the plan was built from (dependencies and tags). */
  tree: DesignTree
  sessionId: string
  /** Dependencies already satisfied before the run (done/skipped/awaiting). */
  satisfied: string[]
  nested: BundledNested
  signal: AbortSignal
  testCommand?: string
  apply: (execution: DesignExecution) => Promise<void>
}

const nowIso = (): string => new Date().toISOString()

function clip(text: string, max: number): string {
  const trimmed = text.trim()
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed
}

function replaceEntry(
  entries: DesignExecutionEntry[],
  nodeId: string,
  next: DesignExecutionEntry,
): DesignExecutionEntry[] {
  return entries.map((entry) => (entry.nodeId === nodeId ? next : entry))
}

function nodeNote(report: NodeReport | null, at: string): string {
  const parts = [
    report?.summary?.trim() ?? '',
    report?.files?.length ? `改动 ${report.files.join('、')}` : '',
    report?.tests?.trim() ? `检查：${report.tests.trim()}` : '',
  ].filter(Boolean)
  return clip(`实现完成（${at}）${parts.length > 0 ? `：${parts.join('；')}` : ''}`, NOTE_MAX)
}

function failureReason(error: string | undefined, text: string | undefined): string {
  const direct = error?.trim()
  if (direct) return clip(direct, NOTE_MAX)
  const tail = text?.trim()
  return tail
    ? `实现 agent 没有返回可解析结论：${clip(tail, NOTE_MAX - 20)}`
    : '实现 agent 没有返回结论'
}

export function normalizeMaxConcurrent(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 3
  return Math.min(MAX_CONCURRENT_LIMIT, Math.max(1, Math.trunc(value)))
}

export async function runDesignExecution(input: DesignExecutionRunInput): Promise<DesignExecution> {
  const { tree, sessionId, nested, signal } = input
  const satisfied = new Set(input.satisfied)
  const byId = new Map(tree.nodes.map((node) => [node.id, node]))
  const titleOf = (id: string): string => byId.get(id)?.title ?? id
  const maxConcurrent = normalizeMaxConcurrent(input.execution.maxConcurrent)
  const reports = new Map<string, NodeReport>()

  let entries = input.execution.entries.map((entry) => ({
    ...entry,
    dependsOn: [...entry.dependsOn],
  }))
  let execution: DesignExecution = { ...input.execution, entries }

  const apply = async (): Promise<void> => {
    execution = { ...execution, entries }
    await input.apply(execution)
  }

  await apply()

  const running = new Map<string, Promise<void>>()

  const startNode = async (entry: DesignExecutionEntry): Promise<void> => {
    const node = byId.get(entry.nodeId)
    if (!node) return
    const started = markStarted(entry, nowIso())
    entries = replaceEntry(entries, entry.nodeId, started)
    await apply()

    const dependencies: ImplementationDependency[] = entry.dependsOn
      .map((depId) => byId.get(depId))
      .filter((dep): dep is DesignNode => dep !== undefined)
      .map((dep) => {
        const done = entries.find((row) => row.nodeId === dep.id)
        return done?.state === 'implemented'
          ? { node: dep, ...(done.note ? { note: done.note } : {}), state: 'this-run' as const }
          : { node: dep, state: 'prior' as const }
      })
    const ancestors = ancestorPath(byId, node)

    const task = (async (): Promise<void> => {
      let result: Awaited<ReturnType<BundledNested>>
      try {
        result = await nested(
          {
            prompt: implementPrompt({ tree, node, ancestors, dependencies }),
            system: IMPLEMENT_SYSTEM,
            sessionId,
          },
          signal,
        )
      } catch (err) {
        result = { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
      if (signal.aborted) return
      const current = entries.find((row) => row.nodeId === entry.nodeId)
      if (!current || current.state !== 'running') return

      const report = result.ok ? parseNodeReport(result.text) : null
      if (result.ok && report?.ok) {
        reports.set(node.id, report)
        entries = replaceEntry(
          entries,
          node.id,
          markSucceeded(current, nodeNote(report, nowIso()), nowIso()),
        )
      } else {
        const reason = result.ok
          ? (report?.reason ?? failureReason(undefined, result.text))
          : failureReason(result.error, result.text)
        entries = replaceEntry(entries, node.id, markFailed(current, reason, nowIso()))
        entries = propagateBlocked(entries, satisfied, titleOf)
      }
      await apply()
    })().finally(() => {
      running.delete(node.id)
    })
    running.set(node.id, task)
  }

  try {
    while (!isSettled(entries)) {
      if (signal.aborted) break
      const ready = readyEntries(entries, satisfied)
      for (const entry of ready) {
        if (running.size >= maxConcurrent) break
        await startNode(entry)
      }
      if (running.size === 0) {
        // Nothing is running and nothing new became ready: the remaining
        // entries are waiting on a dependency that can no longer finish.
        const before = entries
        entries = propagateBlocked(entries, satisfied, titleOf)
        if (
          entries === before ||
          countStates(entries).remaining === countStates(before).remaining
        ) {
          entries = entries.map((entry) =>
            entry.state === 'waiting' || entry.state === 'ready'
              ? {
                  ...entry,
                  state: 'blocked' as const,
                  endedAt: nowIso(),
                  note: '依赖无法满足，未派发',
                }
              : entry,
          )
        }
        await apply()
        if (readyEntries(entries, satisfied).length === 0 && running.size === 0) break
        continue
      }
      await Promise.race([...running.values()])
    }
  } finally {
    if (running.size > 0) await Promise.allSettled([...running.values()])
  }

  if (signal.aborted) {
    return finish({ status: 'cancelled' })
  }

  const counts = countStates(entries)
  if (counts.failed > 0 || counts.blocked > 0) {
    const blocked = entries.filter((entry) => entry.state === 'failed' || entry.state === 'blocked')
    return finish({
      status: 'failed',
      error: clip(
        `${blocked.length} 个节点没有实现：${blocked
          .slice(0, 5)
          .map((entry) => `${titleOf(entry.nodeId)}（${entry.note ?? entry.state}）`)
          .join('；')}`,
        NOTE_MAX,
      ),
    })
  }

  const reportList = entries
    .filter((entry) => entry.state === 'implemented')
    .map((entry) => {
      const node = byId.get(entry.nodeId)
      const report = reports.get(entry.nodeId)
      return node
        ? {
            node,
            ...(report?.summary ? { summary: report.summary } : {}),
            ...(report?.files?.length ? { files: report.files } : {}),
            ...(report?.tests ? { tests: report.tests } : {}),
          }
        : null
    })
    .filter((row): row is NonNullable<typeof row> => row !== null)

  execution = { ...execution, phase: 'integrating', entries }
  await apply()

  let integration: Awaited<ReturnType<BundledNested>>
  try {
    integration = await nested(
      {
        prompt: integrationPrompt({
          tree,
          reports: reportList,
          ...(input.testCommand ? { testCommand: input.testCommand } : {}),
        }),
        system: INTEGRATE_SYSTEM,
        sessionId,
      },
      signal,
    )
  } catch (err) {
    integration = { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  if (signal.aborted) return finish({ status: 'cancelled' })

  execution = { ...execution, phase: 'testing', entries }
  await apply()

  const report = integration.ok ? parseIntegrationReport(integration.text) : null
  if (report?.ok) {
    return finish({
      status: 'passed',
      test: {
        status: 'passed',
        ...((report.command ?? input.testCommand)
          ? { command: report.command ?? input.testCommand }
          : {}),
        ...(report.summary ? { summary: report.summary } : {}),
        ...(report.rounds ? { rounds: report.rounds } : {}),
      },
    })
  }

  const summary = report?.summary ?? report?.reason
  const failures = report?.failures ?? integration.text
  return finish({
    status: 'failed',
    test: {
      status: 'failed',
      ...((report?.command ?? input.testCommand)
        ? { command: report?.command ?? input.testCommand }
        : {}),
      ...(summary ? { summary } : {}),
      ...(report?.rounds ? { rounds: report.rounds } : {}),
    },
    error: clip(
      integration.ok
        ? (report?.reason ?? `集成/测试未通过${failures ? `：${failures}` : ''}`)
        : `集成 agent 失败：${integration.error ?? '未知错误'}`,
      NOTE_MAX,
    ),
  })

  async function finish(
    patch: Partial<DesignExecution> & Pick<DesignExecution, 'status'>,
  ): Promise<DesignExecution> {
    execution = {
      ...execution,
      ...patch,
      entries,
      endedAt: nowIso(),
      phase: undefined,
    }
    await apply()
    return execution
  }
}

function ancestorPath(byId: Map<string, DesignNode>, node: DesignNode): DesignNode[] {
  const path: DesignNode[] = []
  const seen = new Set<string>()
  let current: DesignNode | undefined = node
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    path.unshift(current)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return path
}
