import { describe, expect, it } from 'vitest'
import type { BundledNested, BundledNestedResult, CallToolResult } from '../../../plugin/bundled.js'
import type { NodeExecContext } from '../kinds.js'
import type { SubProgressRow } from '../progress.js'
import { executeAgentDag } from './execute.js'

const IMPLEMENT_SYSTEM = 'impl'
const INTEGRATE_SYSTEM = 'integrator'

function ctx(
  nested: BundledNested,
  overrides: Partial<NodeExecContext> = {},
): { context: NodeExecContext; reports: SubProgressRow[][] } {
  const reports: SubProgressRow[][] = []
  const context: NodeExecContext = {
    runId: 'run-1',
    nodeId: '5',
    sessionId: 's1',
    signal: new AbortController().signal,
    network: 'allow',
    nested,
    callTool: async (): Promise<CallToolResult> => ({ content: [] }),
    reportSubProgress: (rows) => reports.push(rows),
    ...overrides,
  }
  return { context, reports }
}

function unitSpec(
  units: Array<Record<string, unknown>>,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    spec: { version: 1, units, ...extra },
    system: IMPLEMENT_SYSTEM,
    integration_prompt: 'Integrate. {{reports}}',
    integration_system: INTEGRATE_SYSTEM,
  }
}

const okReport = (summary = 'done'): BundledNestedResult => ({
  ok: true,
  text: `{"ok":true,"summary":"${summary}","files":["src/${summary}.ts"]}`,
})

const failReport: BundledNestedResult = {
  ok: true,
  text: '{"ok":false,"reason":"cannot implement"}',
}

describe('executeAgentDag', () => {
  it('runs dependencies in order, then integration, and reports sub-progress', async () => {
    const order: string[] = []
    const nested: BundledNested = async (input) => {
      if (input.system === INTEGRATE_SYSTEM) {
        order.push('integration')
        expect(input.prompt).toContain('done-a')
        expect(input.prompt).not.toContain('{{reports}}')
        return {
          ok: true,
          text: '{"ok":true,"command":"pnpm test","summary":"wired","rounds":1}',
        }
      }
      order.push(input.prompt)
      return okReport(input.prompt)
    }
    const { context, reports } = ctx(nested)
    const out = await executeAgentDag(
      unitSpec([
        { id: 'a', title: 'A', prompt: 'done-a' },
        { id: 'b', title: 'B', prompt: 'done-b', dependsOn: ['a'] },
      ]),
      context,
    )

    expect(order).toEqual(['done-a', 'done-b', 'integration'])
    const result = out[0] as {
      ok: boolean
      units: Array<{ id: string; status: string; attempts: number }>
      integration?: { status: string; verdict?: { command?: string } }
    }
    expect(result.ok).toBe(true)
    expect(result.units.map((row) => [row.id, row.status, row.attempts])).toEqual([
      ['a', 'implemented', 1],
      ['b', 'implemented', 1],
    ])
    expect(result.integration?.status).toBe('completed')
    expect(result.integration?.verdict?.command).toBe('pnpm test')
    expect(String(out[1])).toContain('单元 2/2')
    expect(out[2]).toBe('ok')

    const last = reports.at(-1) ?? []
    expect(last.map((row) => [row.id, row.role, row.status])).toEqual([
      ['a', 'unit', 'completed'],
      ['b', 'unit', 'completed'],
      ['__integration', 'integration', 'completed'],
    ])
    expect(last.every((row) => row.parentId === '5')).toBe(true)
  })

  it('retries a failed unit once before failing the dependency chain', async () => {
    let attempts = 0
    const nested: BundledNested = async (input) => {
      if (input.system === INTEGRATE_SYSTEM) {
        return { ok: true, text: '{"ok":true,"command":"pnpm test","summary":"wired"}' }
      }
      attempts += 1
      return attempts === 1 ? failReport : okReport('second')
    }
    const { context } = ctx(nested)
    const out = await executeAgentDag(
      unitSpec([{ id: 'a', prompt: 'u-a', maxAttempts: 2 }]),
      context,
    )
    const result = out[0] as { ok: boolean; units: Array<{ status: string; attempts: number }> }
    expect(attempts).toBe(2)
    expect(result.ok).toBe(true)
    expect(result.units[0]).toMatchObject({ status: 'implemented', attempts: 2 })
  })

  it('blocks downstream units, skips integration and explains the failure', async () => {
    const calls: string[] = []
    const nested: BundledNested = async (input) => {
      calls.push(input.prompt)
      if (input.system === INTEGRATE_SYSTEM) throw new Error('integration must not run')
      return failReport
    }
    const { context } = ctx(nested)
    const out = await executeAgentDag(
      unitSpec([
        { id: 'a', title: 'A', prompt: 'u-a', maxAttempts: 1 },
        { id: 'b', title: 'B', prompt: 'u-b', dependsOn: ['a'] },
      ]),
      context,
    )
    // `b` is never dispatched: its dependency failed.
    expect(calls).toEqual(['u-a'])
    const result = out[0] as {
      ok: boolean
      error?: string
      units: Array<{ id: string; status: string; error?: string }>
      integration?: { status: string }
    }
    expect(result.ok).toBe(false)
    expect(result.units[0]?.status).toBe('failed')
    expect(result.units[1]?.status).toBe('blocked')
    expect(result.units[1]?.error).toContain('未完成')
    expect(result.integration?.status).toBe('skipped')
    expect(result.error).toContain('2 个单元没有实现')
    expect(out[2]).toBe(result.error)
  })

  it('requires a strict JSON verdict unless the unit opts out', async () => {
    const nested: BundledNested = async (input) =>
      input.prompt === 'no-verdict'
        ? { ok: true, text: 'just prose' }
        : { ok: true, text: 'still prose' }
    const { context } = ctx(nested)
    const out = await executeAgentDag(
      unitSpec([
        { id: 'a', prompt: 'needs-verdict', maxAttempts: 1 },
        { id: 'b', prompt: 'no-verdict', requireVerdict: false, maxAttempts: 1 },
      ]),
      context,
    )
    const result = out[0] as {
      ok: boolean
      units: Array<{ id: string; status: string; error?: string }>
      error?: string
    }
    expect(result.units[0]).toMatchObject({ id: 'a', status: 'failed' })
    expect(result.units[0]?.error).toContain('没有返回可解析结论')
    expect(result.units[1]).toMatchObject({ id: 'b', status: 'implemented' })
    expect(result.ok).toBe(false)
  })

  it('reports integration failure without losing unit results', async () => {
    const nested: BundledNested = async (input) =>
      input.system === INTEGRATE_SYSTEM
        ? {
            ok: true,
            text: '{"ok":false,"command":"pnpm test","reason":"tests fail","failures":"1"}',
          }
        : okReport()
    const { context } = ctx(nested)
    const out = await executeAgentDag(unitSpec([{ id: 'a', prompt: 'u-a' }]), context)
    const result = out[0] as {
      ok: boolean
      error?: string
      units: Array<{ status: string }>
      integration?: { status: string; error?: string; verdict?: { reason?: string } }
    }
    expect(result.ok).toBe(false)
    expect(result.units[0]?.status).toBe('implemented')
    expect(result.integration?.status).toBe('failed')
    expect(result.integration?.verdict?.reason).toBe('tests fail')
    expect(result.error).toContain('tests fail')
  })

  it('stops on an aborted run', async () => {
    const controller = new AbortController()
    const nested: BundledNested = async () => {
      controller.abort(new Error('cancelled'))
      return okReport()
    }
    const { context } = ctx(nested, { signal: controller.signal })
    await expect(executeAgentDag(unitSpec([{ id: 'a', prompt: 'u-a' }]), context)).rejects.toThrow(
      'run cancelled or timed out',
    )
  })
})
