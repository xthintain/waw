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
import { PREFLIGHT_AUDIT_TEMPLATE_ID } from './preflight-audit-template.js'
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
      [
        EXPLORE_TEMPLATE_ID,
        EXPLORE_QUICK_TEMPLATE_ID,
        DESIGN_PARALLEL_TEMPLATE_ID,
        PREFLIGHT_AUDIT_TEMPLATE_ID,
      ].sort(),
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

describe('preflight-audit template', () => {
  it('is a DynamicAgents graph with report/result outputs and a failure assertion after them', () => {
    const template = BUILTIN_TEMPLATES.find((t) => t.id === PREFLIGHT_AUDIT_TEMPLATE_ID)
    expect(template).toBeDefined()
    expect(template!.resources?.notify).toBe('wake')
    expect(template!.trigger).toBeUndefined()
    expect(template!.locked).toBeUndefined()

    const nodes = Object.values(template!.prompt)
    const dynamic = nodes.find((n) => n.class_type === 'DynamicAgents')
    expect(dynamic).toBeDefined()
    expect(dynamic!.inputs?.system).toContain('waw-playbook-preflight-audit')
    expect(dynamic!.inputs?.system).toContain('REACHABILITY')
    expect(dynamic!.inputs?.system).toContain('IMPACT')
    expect(dynamic!.inputs?.system).toContain('DEFENSES')
    expect(dynamic!.inputs?.system).toContain('.waw/audits/')

    const outputs = nodes.filter((n) => n.class_type === 'Output')
    expect(outputs.map((n) => n.inputs?.key)).toEqual(expect.arrayContaining(['report', 'result']))

    const assertion = nodes.find((n) => n.class_type === 'Assert')
    expect(Array.isArray(assertion?.inputs?.after)).toBe(true)
    expect(assertion!.inputs!.after).toHaveLength(2)
  })

  it('is discoverable through the store get/list and reports a report key', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-workflows-'))
    const store = new WorkflowTemplateStore(dir)
    const got = await store.get(PREFLIGHT_AUDIT_TEMPLATE_ID)
    expect(got?.builtin).toBe(true)
    expect(got?.resources?.notify).toBe('wake')
    expect(
      Object.values(got!.prompt).some(
        (n) => n.class_type === 'Output' && n.inputs?.key === 'report',
      ),
    ).toBe(true)
  })
})

describe('preflight-audit wake summary', () => {
  const SUMMARY = {
    ok: true,
    reportPath: '.waw/audits/20261217-033000/AUDIT-REPORT.md',
    counts: { confirmed: 2, disputed: 1, predates: 0, bySeverity: { P0: 0, P1: 1, P2: 1, P3: 0 } },
    coverage: '扫了 tui/src/agent，跳过 node_modules',
    topRisks: ['P1: token 泄漏', 'P2: 重试无上限'],
  }
  const REPORT_BODY = 'REPORT-BODY-'.repeat(600)

  function auditGraph(orchestrationText: string): WorkflowPrompt {
    return {
      '1': {
        class_type: 'InputJson',
        inputs: {
          value: {
            ok: true,
            orchestration: { ok: true, text: orchestrationText },
          },
        },
      },
      '2': { class_type: 'InputText', inputs: { text: REPORT_BODY } },
      '3': { class_type: 'Output', inputs: { key: 'report', value: ['2', 0] } },
      '4': { class_type: 'Output', inputs: { key: 'result', value: ['1', 0] } },
    }
  }

  it('wakes with the summary JSON only, never the report body', async () => {
    const { runs, calls } = harness(() => ({ ok: true }))
    const submitted = runs.start({
      sessionId: 's1',
      templateId: PREFLIGHT_AUDIT_TEMPLATE_ID,
      label: '审计 tui/src/agent',
      prompt: auditGraph(JSON.stringify(SUMMARY)),
      resources: { notify: 'wake' },
    })
    const done = await waitForRun(runs, submitted.id)
    expect(done.status).toBe('completed')
    expect(calls).toHaveLength(1)
    const task = calls[0]!.task
    expect(task).toContain('[audit] 规划前审计完成')
    expect(task).toContain('审计 tui/src/agent')
    expect(task).toContain(SUMMARY.reportPath)
    expect(task).toContain('确认 2')
    expect(task).toContain('P1 1')
    expect(task).toContain('争议 1')
    expect(task).toContain('扫了 tui/src/agent')
    expect(task).toContain('token 泄漏')
    expect(task).not.toContain('REPORT-BODY-')
    expect(task.length).toBeLessThanOrEqual(1700)
  })

  it('falls back to a clipped body when the orchestrator returned no summary JSON', async () => {
    const { runs, calls } = harness(() => ({ ok: true }))
    const submitted = runs.start({
      sessionId: 's1',
      templateId: PREFLIGHT_AUDIT_TEMPLATE_ID,
      label: '没给摘要',
      prompt: auditGraph('我忘了输出 JSON，这是散文结论。'),
      resources: { notify: 'wake' },
    })
    await waitForRun(runs, submitted.id)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.task).toContain('[audit] 规划前审计完成')
    expect(calls[0]!.task).toContain('没有返回约定的摘要 JSON')
  })

  it('wakes on failure with the reason, and never on cancel', async () => {
    const failing = harness(() => ({ ok: true }))
    const failedGraph: WorkflowPrompt = {
      '1': { class_type: 'InputText', inputs: { text: 'x' } },
      '2': { class_type: 'Tool', inputs: { name: 'nope::tool', args: {} } },
      '3': { class_type: 'Output', inputs: { key: 'report', value: ['2', 0] } },
    }
    const failed = failing.runs.start({
      sessionId: 's1',
      templateId: PREFLIGHT_AUDIT_TEMPLATE_ID,
      label: '坏审计',
      prompt: failedGraph,
      resources: { notify: 'wake' },
    })
    const done = await waitForRun(failing.runs, failed.id)
    expect(done.status).toBe('failed')
    expect(failing.calls).toHaveLength(1)
    expect(failing.calls[0]!.task).toContain('任务失败')
    expect(failing.calls[0]!.task).toContain('坏审计')

    // Cancelled: the abort is a user decision, so nothing is woken.
    const cancelledCalls: string[] = []
    const runs = new WorkflowRuns({
      nested: (_input, signal) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ ok: false, error: 'aborted' }), {
            once: true,
          })
        }),
      callTool: async (): Promise<CallToolResult> => ({ content: [] }),
      emitStatus: () => undefined,
      wake: (task) => {
        cancelledCalls.push(task)
        return { ok: true }
      },
    })
    const slow: WorkflowPrompt = {
      '1': { class_type: 'InputText', inputs: { text: 'x' } },
      '2': { class_type: 'Agent', inputs: { prompt: ['1', 0] } },
      '3': { class_type: 'Output', inputs: { key: 'report', value: ['2', 0] } },
    }
    const running = runs.start({
      sessionId: 's1',
      templateId: PREFLIGHT_AUDIT_TEMPLATE_ID,
      prompt: slow,
      resources: { notify: 'wake' },
    })
    for (let i = 0; i < 100 && runs.get(running.id)?.status !== 'running'; i += 1) {
      await new Promise((r) => setTimeout(r, 5))
    }
    runs.cancel(running.id)
    const settled = await waitForRun(runs, running.id)
    expect(settled.status).toBe('cancelled')
    expect(cancelledCalls).toHaveLength(0)
  })
})
