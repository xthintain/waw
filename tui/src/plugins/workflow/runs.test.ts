/**
 * Run-level terminal behaviour.
 *
 * Only a stop or a timeout aborts the shared signal, so a node failure can leave
 * a *sibling* node (an AgentDag unit) still running after `finish()`. These
 * cases pin what the registry stores once a run is over: settled rows, progress
 * counted from them, and no late report putting a spinner back on the task.
 */
import { describe, expect, it } from 'vitest'
import type { BundledNested } from '../../plugin/bundled.js'
import { WorkflowRuns, type WorkflowRunSummary } from './runs.js'
import type { WorkflowPrompt } from './types.js'

const TERMINAL = new Set<WorkflowRunSummary['status']>(['completed', 'failed', 'cancelled'])

function harness(nested: BundledNested): WorkflowRuns {
  return new WorkflowRuns({
    nested,
    callTool: async () => ({ content: [] }),
    emitStatus: () => undefined,
  })
}

async function settle(
  runs: WorkflowRuns,
  runId: string,
  timeoutMs = 2000,
): Promise<WorkflowRunSummary> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const run = runs.get(runId)
    if (run && TERMINAL.has(run.status)) return run
    if (Date.now() > deadline) throw new Error(`run ${runId} did not settle`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

const twoUnits = [
  { id: 'b1', title: 'B1', prompt: 'u-b1' },
  { id: 'b2', title: 'B2', prompt: 'u-b2' },
]

/** An AgentDag beside an Assert that fails on the first tick, both ready. */
const dagBesideFailingAssert: WorkflowPrompt = {
  '5': {
    class_type: 'AgentDag',
    inputs: {
      spec: { version: 1, units: twoUnits },
      system: 'impl',
    },
  },
  '9': {
    class_type: 'Assert',
    inputs: { condition: false, message: 'boom' },
  },
}

describe('terminal run snapshots', () => {
  it('ignores a unit report that lands after a sibling failed the run', async () => {
    const release: Array<() => void> = []
    const nested: BundledNested = () =>
      new Promise((resolve) => {
        release.push(() => resolve({ ok: true, text: '{"ok":true,"summary":"late"}' }))
      })
    const runs = harness(nested)
    const submitted = runs.start({
      sessionId: 's1',
      prompt: dagBesideFailingAssert,
      resources: { notify: 'none' },
    })
    const done = await settle(runs, submitted.id)

    expect(done.status).toBe('failed')
    expect(done.subProgress?.map((row) => [row.id, row.status])).toEqual([
      ['b1', 'skipped'],
      ['b2', 'skipped'],
    ])
    expect(done.progressBasis).toBe('subnodes')
    expect(done.progress).toEqual({ done: 2, total: 2 })

    // The DAG never got the failure: releasing its units reports again.
    expect(release).toHaveLength(2)
    for (const fn of release) fn()
    await new Promise((resolve) => setTimeout(resolve, 20))

    const after = runs.get(submitted.id)
    expect(after?.status).toBe('failed')
    expect(after?.subProgress?.map((row) => row.status)).toEqual(['skipped', 'skipped'])
    expect(after?.subProgress?.some((row) => row.status === 'running')).toBe(false)
    expect(after?.progress).toEqual({ done: 2, total: 2 })
  })

  it('settles timed-out units with the timeout wording', async () => {
    const nested: BundledNested = (_input, signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve({ ok: false, error: 'aborted' }), {
          once: true,
        })
      })
    const runs = harness(nested)
    const submitted = runs.start({
      sessionId: 's1',
      prompt: {
        '5': {
          class_type: 'AgentDag',
          inputs: { spec: { version: 1, units: twoUnits }, system: 'impl' },
        },
      },
      resources: { notify: 'none', timeoutSec: 0.05, maxConcurrent: 2 },
    })
    const done = await settle(runs, submitted.id)

    expect(done.status).toBe('failed')
    expect(done.error).toContain('timed out')
    expect(done.subProgress?.map((row) => row.status)).toEqual(['skipped', 'skipped'])
    for (const row of done.subProgress ?? []) {
      expect(row.endedAt).toBeTruthy()
      expect(row.error).toContain('超时')
    }
    expect(done.progress).toEqual({ done: 2, total: 2 })
  })
})
