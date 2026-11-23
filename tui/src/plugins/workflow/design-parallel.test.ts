import { describe, expect, it } from 'vitest'
import type { BundledNested } from '../../plugin/bundled.js'
import { BUILTIN_TEMPLATES } from './builtin-templates.js'
import { DESIGN_PARALLEL_TEMPLATE_ID } from './design-parallel-template.js'
import { WorkflowRuns, type WorkflowRunSummary } from './runs.js'

const IMPLEMENT_SYSTEM = 'impl-system'
const INTEGRATE_SYSTEM = 'integration-system'

function harness(nested: BundledNested): WorkflowRuns {
  return new WorkflowRuns({
    nested,
    callTool: async () => ({ content: [] }),
    emitStatus: () => undefined,
    getTemplate: async (id) => BUILTIN_TEMPLATES.find((template) => template.id === id) ?? null,
  })
}

async function waitForRun(
  runs: WorkflowRuns,
  runId: string,
  timeoutMs = 2000,
): Promise<WorkflowRunSummary> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const run = runs.get(runId)!
    if (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') {
      return run
    }
    if (Date.now() > deadline) throw new Error(`run ${runId} did not settle`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function fills(units: Array<Record<string, unknown>>): Record<string, unknown> {
  return {
    '1.value': { version: 1, context: '项目：演示', units },
    '2.text': IMPLEMENT_SYSTEM,
    '3.text': '集成并测试。\n{{reports}}\n最后一行 JSON',
    '4.text': INTEGRATE_SYSTEM,
  }
}

describe('design-parallel template', () => {
  it('is locked to the design tree and cannot be started by hand', async () => {
    const template = BUILTIN_TEMPLATES.find((row) => row.id === DESIGN_PARALLEL_TEMPLATE_ID)
    expect(template).toMatchObject({ trigger: 'design-tree', locked: true })
    const runs = harness(async () => ({ ok: true, text: '{"ok":true}' }))
    // `startFromTemplate` is the mechanism's own entry, so it accepts the
    // template; the manual paths (`workflow::run`, POST /workflow/run) are
    // guarded separately by `trigger`.
    await expect(
      runs.startFromTemplate(DESIGN_PARALLEL_TEMPLATE_ID, {
        sessionId: 's1',
        fills: { '9.condition': true },
      }),
    ).rejects.toThrow(/unknown template fills/)
  })

  it('runs units in parallel, integrates, and completes through Assert', async () => {
    const runs = harness(async (input) =>
      input.system === INTEGRATE_SYSTEM
        ? { ok: true, text: '{"ok":true,"command":"pnpm test","summary":"wired","rounds":1}' }
        : { ok: true, text: '{"ok":true,"summary":"done","files":["src/a.ts"]}' },
    )
    const submitted = await runs.startFromTemplate(DESIGN_PARALLEL_TEMPLATE_ID, {
      sessionId: 's1',
      label: '并行实现 · 演示',
      fills: fills([
        { id: 'a', title: 'A', prompt: 'u-a' },
        { id: 'b', title: 'B', prompt: 'u-b' },
      ]),
      resources: { notify: 'none' },
    })
    const done = await waitForRun(runs, submitted.id)

    expect(done.status).toBe('completed')
    expect(done.templateId).toBe(DESIGN_PARALLEL_TEMPLATE_ID)
    const result = done.outputs?.result as {
      ok: boolean
      units: Array<{ id: string; status: string }>
      integration?: { status: string }
    }
    expect(result.ok).toBe(true)
    expect(result.units.map((row) => row.status)).toEqual(['implemented', 'implemented'])
    expect(result.integration?.status).toBe('completed')
    expect(String(done.outputs?.report)).toContain('单元 2/2')

    expect(done.progressBasis).toBe('subnodes')
    expect(done.progress).toEqual({ done: 2, total: 2 })
    expect(done.subProgress?.map((row) => [row.id, row.role, row.status])).toEqual([
      ['a', 'unit', 'completed'],
      ['b', 'unit', 'completed'],
      ['__integration', 'integration', 'completed'],
    ])
    // The run must never wake the conversation.
    expect(done.notified).toBeUndefined()
  })

  it('fails the run but keeps the report when a unit cannot be implemented', async () => {
    const runs = harness(async (input) =>
      input.system === INTEGRATE_SYSTEM
        ? { ok: true, text: '{"ok":true}' }
        : input.prompt === 'bad'
          ? { ok: true, text: '{"ok":false,"reason":"blocked by missing API"}' }
          : { ok: true, text: '{"ok":true,"summary":"done"}' },
    )
    const submitted = await runs.startFromTemplate(DESIGN_PARALLEL_TEMPLATE_ID, {
      sessionId: 's1',
      fills: fills([
        { id: 'a', title: 'A', prompt: 'bad', maxAttempts: 1 },
        { id: 'b', title: 'B', prompt: 'u-b', dependsOn: ['a'] },
      ]),
      resources: { notify: 'none' },
    })
    const done = await waitForRun(runs, submitted.id)

    // Assert turns `result.ok === false` into a failed run...
    expect(done.status).toBe('failed')
    expect(done.error).toContain('没有实现')
    // ...while Output ran first, so the panel still has the report and result.
    expect(String(done.outputs?.report)).toContain('单元 0/2')
    const result = done.outputs?.result as {
      ok: boolean
      units: Array<{ id: string; status: string }>
      integration?: { status: string }
    }
    expect(result.ok).toBe(false)
    expect(result.units.map((row) => row.status)).toEqual(['failed', 'blocked'])
    expect(result.integration?.status).toBe('skipped')
    expect(done.subProgress?.find((row) => row.id === '__integration')?.status).toBe('skipped')
  })

  it('settles in-flight unit rows when the run is cancelled', async () => {
    // Units that never answer on their own: the only way out is the abort, which
    // is exactly the window where a `running` row used to outlive the run.
    const runs = harness(
      (_input, signal) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ ok: false, error: 'aborted' }), {
            once: true,
          })
        }),
    )
    const submitted = await runs.startFromTemplate(DESIGN_PARALLEL_TEMPLATE_ID, {
      sessionId: 's1',
      fills: fills([
        { id: 'a', title: 'A', prompt: 'u-a' },
        { id: 'b', title: 'B', prompt: 'u-b' },
      ]),
      resources: { notify: 'none' },
    })
    const deadline = Date.now() + 2000
    while (!runs.get(submitted.id)?.subProgress?.some((row) => row.status === 'running')) {
      if (Date.now() > deadline) throw new Error('units never started')
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(runs.cancel(submitted.id)).toBe(true)
    const done = await waitForRun(runs, submitted.id)

    expect(done.status).toBe('cancelled')
    expect(done.progressBasis).toBe('subnodes')
    expect(done.subProgress?.map((row) => [row.id, row.status])).toEqual([
      ['a', 'skipped'],
      ['b', 'skipped'],
    ])
    for (const row of done.subProgress ?? []) {
      expect(row.endedAt).toBeTruthy()
      expect(row.error).toContain('取消')
    }
    // Nothing remains live on a run that is already over.
    expect(done.subProgress?.some((row) => row.status === 'running')).toBe(false)
    // `done` counts every terminal row by contract (a failed run with zero
    // implemented units already reports 2/2); settlement must keep that shape.
    expect(done.progress).toEqual({ done: 2, total: 2 })
  })
})
