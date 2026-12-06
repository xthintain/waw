/**
 * `AgentDag`: a static workflow node that runs a dynamic unit graph.
 *
 * WHY THIS IS A NODE AND NOT A GRAPH BUILDER
 *
 * The workflow engine is a fixed, validated graph; its fills only replace
 * literals. Design-tree leaves are discovered at runtime, so a graph cannot
 * contain one node per leaf. This node keeps the outer graph static and takes
 * the run's unit DAG as data. It reproduces the semantics a plain static graph
 * cannot: retry, blocked propagation, independent branches continuing, and an
 * integration pass only when every unit implemented.
 *
 * WHAT IT DOES NOT DO
 *
 * It does not know what a design tree is. Prompts, titles and dependencies are
 * supplied by the caller; the result keeps the child's verdict object intact so
 * the caller can read its own fields (`files`, `tests`, `command`, …).
 */
import type {
  TuiAgentDagIntegrationResult,
  TuiAgentDagResult,
  TuiAgentDagSpec,
  TuiAgentDagUnit,
  TuiAgentDagUnitResult,
} from '@waw/shared-types'
import type { NodeExecContext } from '../exec-context.js'
import type { SubProgressRow } from '../progress.js'
import { parseAgentDagSpec } from './spec.js'
import { parseAgentVerdict, verdictReason, type AgentVerdict } from './verdict.js'

const NOTE_MAX = 600

type UnitStateName = 'waiting' | 'running' | 'implemented' | 'failed' | 'blocked'

interface UnitState {
  unit: TuiAgentDagUnit
  state: UnitStateName
  attempts: number
  verdict?: AgentVerdict
  error?: string
  startedAt?: string
  endedAt?: string
}

interface IntegrationState {
  state: 'idle' | 'running' | 'completed' | 'failed' | 'skipped'
  verdict?: AgentVerdict
  error?: string
  startedAt?: string
  endedAt?: string
}

const nowIso = (): string => new Date().toISOString()

function asString(value: unknown): string {
  return value == null ? '' : String(value)
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : []
}

function clip(text: string, max = NOTE_MAX): string {
  const trimmed = text.trim()
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed
}

function subRow(state: UnitState): SubProgressRow {
  const status = {
    waiting: 'pending',
    running: 'running',
    implemented: 'completed',
    failed: 'failed',
    blocked: 'skipped',
  } as const
  return {
    id: state.unit.id,
    parentId: '',
    ...(state.unit.title ? { label: state.unit.title } : {}),
    role: 'unit',
    status: status[state.state],
    attempts: state.attempts,
    ...(state.startedAt ? { startedAt: state.startedAt } : {}),
    ...(state.endedAt ? { endedAt: state.endedAt } : {}),
    ...(state.error ? { error: state.error } : {}),
  }
}

function integrationRow(state: IntegrationState): SubProgressRow {
  const status = {
    idle: 'pending',
    running: 'running',
    completed: 'completed',
    failed: 'failed',
    skipped: 'skipped',
  } as const
  return {
    id: '__integration',
    parentId: '',
    label: '集成',
    role: 'integration',
    status: status[state.state],
    ...(state.startedAt ? { startedAt: state.startedAt } : {}),
    ...(state.endedAt ? { endedAt: state.endedAt } : {}),
    ...(state.error ? { error: state.error } : {}),
  }
}

function propagateBlocked(states: UnitState[]): void {
  let changed = true
  while (changed) {
    changed = false
    const byId = new Map(states.map((state) => [state.unit.id, state]))
    for (const state of states) {
      if (state.state !== 'waiting') continue
      const blocker = (state.unit.dependsOn ?? []).find((dep) => {
        const upstream = byId.get(dep)
        return upstream?.state === 'failed' || upstream?.state === 'blocked'
      })
      if (!blocker) continue
      state.state = 'blocked'
      state.endedAt = nowIso()
      state.error = `依赖「${byId.get(blocker)?.unit.title ?? blocker}」未完成，未派发`
      changed = true
    }
  }
}

function isReady(state: UnitState, byId: ReadonlyMap<string, UnitState>): boolean {
  if (state.state !== 'waiting') return false
  return (state.unit.dependsOn ?? []).every((dep) => byId.get(dep)?.state === 'implemented')
}

function resultOf(state: UnitState): TuiAgentDagUnitResult {
  return {
    id: state.unit.id,
    ...(state.unit.title ? { title: state.unit.title } : {}),
    status:
      state.state === 'implemented'
        ? 'implemented'
        : state.state === 'blocked'
          ? 'blocked'
          : 'failed',
    attempts: state.attempts,
    ...(state.verdict ? { verdict: state.verdict } : {}),
    ...(state.error ? { error: state.error } : {}),
  }
}

function reportText(
  spec: TuiAgentDagSpec,
  states: readonly UnitState[],
  integration: IntegrationState,
): string {
  const lines = states.map((state) => {
    const title = state.unit.title ?? state.unit.id
    const suffix = state.error ? `：${clip(state.error, 200)}` : ''
    return `- [${state.state}] ${title}（${state.unit.id}，${state.attempts} 次）${suffix}`
  })
  if (integration.state !== 'idle') {
    const suffix = integration.error ? `：${clip(integration.error, 200)}` : ''
    lines.push(`- [${integration.state}] 集成${suffix}`)
  }
  return [
    ...(spec.context ? [spec.context, ''] : []),
    `单元 ${states.filter((state) => state.state === 'implemented').length}/${states.length}`,
    ...lines,
  ].join('\n')
}

function failureMessage(states: readonly UnitState[], integration: IntegrationState): string {
  const broken = states.filter((state) => state.state === 'failed' || state.state === 'blocked')
  if (broken.length > 0) {
    return clip(
      `${broken.length} 个单元没有实现：` +
        broken
          .slice(0, 5)
          .map((state) => `${state.unit.title ?? state.unit.id}（${state.error ?? state.state}）`)
          .join('；'),
    )
  }
  if (integration.state === 'failed') {
    return clip(integration.error ?? '集成/测试未通过')
  }
  return '并行实现未通过'
}

export async function executeAgentDag(
  inputs: Record<string, unknown>,
  ctx: NodeExecContext,
): Promise<unknown[]> {
  const parsed = parseAgentDagSpec(inputs.spec)
  if (!parsed.ok) throw new Error(parsed.error)
  const spec = parsed.spec
  const system = asString(inputs.system).trim()
  const modelId = asString(inputs.model_id).trim()
  const integrationPrompt = asString(inputs.integration_prompt).trim()
  const integrationSystem = asString(inputs.integration_system).trim()
  const denyTools = asStringArray(inputs.deny_tools)

  const states: UnitState[] = spec.units.map((unit) => ({
    unit,
    state: 'waiting',
    attempts: 0,
  }))
  let integration: IntegrationState = { state: 'idle' }

  const report = (): void => {
    const rows = states.map(subRow)
    if (integration.state !== 'idle') rows.push(integrationRow(integration))
    for (const row of rows) row.parentId = ctx.nodeId
    ctx.reportSubProgress?.(rows)
  }

  const runUnit = async (state: UnitState): Promise<void> => {
    state.state = 'running'
    state.attempts += 1
    state.startedAt = nowIso()
    state.endedAt = undefined
    delete state.error
    report()

    let result: Awaited<ReturnType<typeof ctx.nested>>
    try {
      result = await ctx.nested(
        {
          prompt: state.unit.prompt,
          ...(system ? { system } : {}),
          ...(modelId ? { modelId } : {}),
          ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
          origin: {
            kind: 'workflow',
            runId: ctx.runId,
            role: 'dag-unit',
            unitId: state.unit.id,
            nodeId: ctx.nodeId,
          },
          ...(denyTools.length > 0 ? { denyTools } : {}),
        },
        ctx.signal,
      )
    } catch (err) {
      result = { ok: false, error: err instanceof Error ? err.message : String(err) }
    }

    if (ctx.signal.aborted) return

    const requireVerdict = state.unit.requireVerdict !== false
    const verdict = result.ok ? parseAgentVerdict(result.text) : null
    const ok = result.ok && (!requireVerdict || verdict?.ok === true)
    if (ok) {
      state.state = 'implemented'
      if (verdict) state.verdict = verdict
      state.endedAt = nowIso()
      report()
      return
    }

    const reason = result.ok
      ? requireVerdict && !verdict
        ? `实现 agent 没有返回可解析结论${result.text?.trim() ? `：${clip(result.text, 300)}` : ''}`
        : (verdictReason(verdict) ?? '实现 agent 报告失败但没给原因')
      : result.error?.trim() || '实现 agent 失败'
    state.error = clip(reason)
    const maxAttempts = state.unit.maxAttempts ?? 2
    if (state.attempts < maxAttempts) {
      state.state = 'waiting'
      state.startedAt = undefined
    } else {
      state.state = 'failed'
      state.endedAt = nowIso()
    }
    propagateBlocked(states)
    report()
  }

  const running = new Map<string, Promise<void>>()
  report()

  while (true) {
    if (ctx.signal.aborted) throw new Error('run cancelled or timed out')
    propagateBlocked(states)
    const byId = new Map(states.map((state) => [state.unit.id, state]))
    const ready = states.filter((state) => isReady(state, byId))
    for (const state of ready) {
      if (running.size >= spec.maxConcurrent!) break
      const promise = runUnit(state).finally(() => {
        running.delete(state.unit.id)
      })
      running.set(state.unit.id, promise)
    }
    if (running.size > 0) {
      await Promise.race([...running.values()])
      continue
    }
    if (ready.length > 0) continue
    break
  }

  for (const state of states) {
    if (state.state !== 'waiting') continue
    state.state = 'blocked'
    state.endedAt = nowIso()
    state.error = '依赖无法满足，未派发'
  }
  if (ctx.signal.aborted) throw new Error('run cancelled or timed out')

  const allImplemented = states.every((state) => state.state === 'implemented')
  if (allImplemented && (integrationPrompt || integrationSystem)) {
    integration = { state: 'running', startedAt: nowIso() }
    report()
    const reportLines = states.map((state) => {
      const verdict: AgentVerdict = state.verdict ?? { ok: true }
      const summary = typeof verdict.summary === 'string' ? verdict.summary : ''
      const files = Array.isArray(verdict.files)
        ? verdict.files.filter((item): item is string => typeof item === 'string')
        : []
      const tests = typeof verdict.tests === 'string' ? verdict.tests : ''
      return [
        `- ${state.unit.title ?? state.unit.id}（${state.unit.id}）`,
        ...(summary ? [`  实现：${clip(summary, 1200)}`] : []),
        ...(files.length > 0 ? [`  文件：${files.join('、')}`] : []),
        ...(tests ? [`  实现时检查：${clip(tests, 800)}`] : []),
      ].join('\n')
    })
    const reportSection =
      reportLines.length > 0
        ? reportLines.join('\n')
        : '本次没有新实现，节点都已实现过；只做接线复核与测试。'
    const prompt = integrationPrompt.includes('{{reports}}')
      ? [spec.context ?? '', integrationPrompt.replace('{{reports}}', reportSection)]
          .filter(Boolean)
          .join('\n\n')
      : [spec.context ?? '', integrationPrompt, '', '本次已实现的单元：', reportSection]
          .filter(Boolean)
          .join('\n')
    let result: Awaited<ReturnType<typeof ctx.nested>>
    try {
      result = await ctx.nested(
        {
          prompt,
          ...(integrationSystem ? { system: integrationSystem } : {}),
          ...(modelId ? { modelId } : {}),
          ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
          origin: {
            kind: 'workflow',
            runId: ctx.runId,
            role: 'dag-integration',
            nodeId: ctx.nodeId,
          },
          ...(denyTools.length > 0 ? { denyTools } : {}),
        },
        ctx.signal,
      )
    } catch (err) {
      result = { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
    if (ctx.signal.aborted) throw new Error('run cancelled or timed out')
    const verdict = result.ok ? parseAgentVerdict(result.text) : null
    if (result.ok && verdict?.ok === true) {
      integration = {
        state: 'completed',
        verdict,
        startedAt: integration.startedAt,
        endedAt: nowIso(),
      }
    } else {
      integration = {
        state: 'failed',
        ...(verdict ? { verdict } : {}),
        startedAt: integration.startedAt,
        endedAt: nowIso(),
        error: clip(
          result.ok
            ? verdict
              ? (verdictReason(verdict) ?? '集成 agent 报告失败但没给原因')
              : `集成 agent 没有返回可解析结论${result.text?.trim() ? `：${clip(result.text, 300)}` : ''}`
            : result.error?.trim() || '集成 agent 失败',
        ),
      }
    }
    report()
  } else if (!allImplemented) {
    integration = { state: 'skipped', endedAt: nowIso(), error: '有单元未实现，跳过集成' }
    report()
  }

  const ok = allImplemented && (integration.state === 'idle' || integration.state === 'completed')
  const result: TuiAgentDagResult = {
    ok,
    units: states.map(resultOf),
    ...(integration.state !== 'idle'
      ? {
          integration: {
            status:
              integration.state === 'completed'
                ? 'completed'
                : integration.state === 'skipped'
                  ? 'skipped'
                  : 'failed',
            ...(integration.verdict ? { verdict: integration.verdict } : {}),
            ...(integration.error ? { error: integration.error } : {}),
          } satisfies TuiAgentDagIntegrationResult,
        }
      : {}),
    ...(ok ? {} : { error: failureMessage(states, integration) }),
  }
  const reportString = reportText(spec, states, integration)
  return [result, reportString, ok ? 'ok' : (result.error ?? 'AgentDag failed')]
}
