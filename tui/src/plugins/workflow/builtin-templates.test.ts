import { existsSync, mkdtempSync, readdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { CallToolResult } from '../../agent/types.js'
import {
  BUILTIN_TEMPLATES,
  EXPLORE_QUICK_TEMPLATE_ID,
  EXPLORE_TEMPLATE_ID,
} from './builtin-templates.js'
import { DESIGN_PARALLEL_TEMPLATE_ID } from './design-parallel-template.js'
import { WorkflowRuns, type WorkflowRunSummary } from './runs.js'
import { WorkflowTemplateStore } from './templates.js'
import type { WorkflowPrompt } from './types.js'
import { validateWorkflowPrompt } from './validate.js'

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

function harness(wake: (task: string, sessionId: string) => { ok: boolean; reason?: string }) {
  const calls: Array<{ task: string; sessionId: string }> = []
  const runs = new WorkflowRuns({
    nested: async () => ({ ok: false, error: 'not used' }),
    callTool: async (): Promise<CallToolResult> => ({
      content: [{ type: 'text', text: 'tool failed' }],
      isError: true,
    }),
    emitStatus: () => undefined,
    wake: (task, sessionId) => {
      calls.push({ task, sessionId })
      return wake(task, sessionId)
    },
  })
  return { runs, calls }
}

const passthroughGraph: WorkflowPrompt = {
  '1': { class_type: 'InputText', inputs: { text: 'hello' } },
  '2': { class_type: 'Output', inputs: { key: 'report', value: ['1', 0] } },
}

describe('builtin explore templates', () => {
  it('both graphs validate and expose a report output', () => {
    for (const template of BUILTIN_TEMPLATES) {
      const result = validateWorkflowPrompt(template.prompt)
      expect(result.ok, `${template.id}: ${result.errors?.join('; ')}`).toBe(true)
      const output = Object.values(template.prompt).find((node) => node.class_type === 'Output')
      expect(output?.inputs?.key).toBe('report')
    }
  })

  it('merges builtins into the store without writing seed files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-workflows-'))
    const store = new WorkflowTemplateStore(dir)
    const list = await store.list()
    expect(list.map((t) => t.id).sort()).toEqual(
      [EXPLORE_TEMPLATE_ID, EXPLORE_QUICK_TEMPLATE_ID, DESIGN_PARALLEL_TEMPLATE_ID].sort(),
    )
    expect(list.every((t) => t.builtin)).toBe(true)
    const files = existsSync(join(dir, 'workflows')) ? readdirSync(join(dir, 'workflows')) : []
    expect(files).toEqual([])
  })

  it('editing a builtin writes a shadow that can be removed to restore it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-workflows-'))
    const store = new WorkflowTemplateStore(dir)
    const updated = await store.update(EXPLORE_TEMPLATE_ID, { name: '我的探索' })
    expect(updated?.name).toBe('我的探索')
    expect(updated?.builtin).toBeUndefined()

    const shadowed = (await store.list()).find((t) => t.id === EXPLORE_TEMPLATE_ID)
    expect(shadowed?.name).toBe('我的探索')
    expect(shadowed?.builtin).toBeUndefined()

    unlinkSync(join(dir, 'workflows', `${EXPLORE_TEMPLATE_ID}.json`))
    const restored = await store.get(EXPLORE_TEMPLATE_ID)
    expect(restored?.name).toBe('代码探索（深入）')
    expect(restored?.builtin).toBe(true)
  })
})

describe('run notify', () => {
  it('wakes the session with the report when notify=wake', async () => {
    const { runs, calls } = harness(() => ({ ok: true }))
    const submitted = runs.start({
      sessionId: 's1',
      prompt: passthroughGraph,
      label: '会话 memory 链路',
      resources: { notify: 'wake' },
    })
    const done = await waitForRun(runs, submitted.id)
    expect(done.status).toBe('completed')
    expect(done.notified).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.sessionId).toBe('s1')
    expect(calls[0]!.task).toContain('会话 memory 链路')
    expect(calls[0]!.task).toContain('hello')
  })

  it('does not wake when notify is none or absent', async () => {
    const { runs, calls } = harness(() => ({ ok: true }))
    const submitted = runs.start({
      sessionId: 's1',
      prompt: passthroughGraph,
      resources: { notify: 'none' },
    })
    await waitForRun(runs, submitted.id)
    expect(calls).toHaveLength(0)
  })

  it('records a refusal instead of failing the run', async () => {
    const { runs } = harness(() => ({ ok: false, reason: 'session is not loaded' }))
    const submitted = runs.start({
      sessionId: 's1',
      prompt: passthroughGraph,
      resources: { notify: 'wake' },
    })
    const done = await waitForRun(runs, submitted.id)
    expect(done.status).toBe('completed')
    expect(done.notified).toBeUndefined()
    expect(done.wakeError).toBe('session is not loaded')
  })

  it('wakes on failure with the reason, not with an empty report', async () => {
    const { runs, calls } = harness(() => ({ ok: true }))
    const failing: WorkflowPrompt = {
      '1': { class_type: 'InputText', inputs: { text: 'x' } },
      '2': { class_type: 'Tool', inputs: { name: 'nope::tool', args: {} } },
      '3': { class_type: 'Output', inputs: { key: 'report', value: ['2', 0] } },
    }
    const submitted = runs.start({
      sessionId: 's1',
      prompt: failing,
      label: '坏图',
      resources: { notify: 'wake' },
    })
    const done = await waitForRun(runs, submitted.id)
    expect(done.status).toBe('failed')
    expect(calls).toHaveLength(1)
    expect(calls[0]!.task).toContain('任务失败')
    expect(calls[0]!.task).toContain('坏图')
  })
})
