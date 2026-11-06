/**
 * The no-plan nudge: one line, once per session, never blocking.
 *
 * It exists because deciding not to plan is fine for a one-shot edit, but a multi-step
 * change that keeps going without one is worth making visible.
 * The test therefore pins the three ways it must stay harmless: a read-only call
 * says nothing, a failed call says nothing, and the call it does annotate still
 * succeeds.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NO_PLAN_HINT, createPlanNudgeStage } from './nudge.js'
import { planTools } from './tools.js'
import { createPlanService } from './service.js'
import type { CallToolResult, ToolContext } from '../../agent/types.js'
import type { ToolCall } from '../../agent/tool-executor.js'

const ctx = (workspaceRoot: string, sessionId?: string): ToolContext => ({
  requestId: 'test',
  signal: new AbortController().signal,
  workspaceRoot,
  ...(sessionId ? { sessionId } : {}),
})

const ok = (text = 'applied'): CallToolResult => ({ content: [{ type: 'text', text }] })

function call(name: string, workspaceRoot: string, sessionId?: string): ToolCall {
  return { name, args: {}, ctx: ctx(workspaceRoot, sessionId) }
}

const nextWith =
  (result: CallToolResult) =>
  (_call: ToolCall): Promise<CallToolResult> =>
    Promise.resolve(result)

describe('createPlanNudgeStage', () => {
  it('appends one suggestion after a successful file change with no plan', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-nudge-'))
    const nudge = createPlanNudgeStage(dir)
    const res = await nudge.stage(call('cmd::apply_patch', dir), nextWith(ok('patched')))
    // The tool's own output is untouched; the hint rides as its own block, so a
    // JSON envelope stays parseable.
    expect(res.content[0]).toEqual({ type: 'text', text: 'patched' })
    expect(res.content.at(-1)).toEqual({ type: 'text', text: NO_PLAN_HINT })
    // The change still counts as a success.
    expect(res.isError).toBeUndefined()
  })

  it('stays quiet for a read-only tool', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-nudge-'))
    const nudge = createPlanNudgeStage(dir)
    const res = await nudge.stage(call('fs::read_file', dir), nextWith(ok('content')))
    expect(JSON.stringify(res)).not.toContain('文件改动没有建计划')
  })

  it('stays quiet when the call already failed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-nudge-'))
    const nudge = createPlanNudgeStage(dir)
    const res = await nudge.stage(
      call('fs::write_file', dir),
      nextWith({ content: [{ type: 'text', text: 'boom' }], isError: true }),
    )
    expect(JSON.stringify(res)).not.toContain('文件改动没有建计划')
  })

  it('stays quiet while a plan is active', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-nudge-'))
    const create = planTools(createPlanService(dir)).find(
      ([def]) => def.name === 'cmd::plan::create',
    )![1]
    await create({ objective: 'x' }, ctx(dir))
    const nudge = createPlanNudgeStage(dir)
    const res = await nudge.stage(call('fs::write_file', dir), nextWith(ok()))
    expect(JSON.stringify(res)).not.toContain('文件改动没有建计划')
  })

  it('nudges at most once per session', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-nudge-'))
    const nudge = createPlanNudgeStage(dir)
    const first = await nudge.stage(call('fs::write_file', dir), nextWith(ok()))
    expect(JSON.stringify(first)).toContain('文件改动没有建计划')
    const second = await nudge.stage(call('fs::write_file', dir), nextWith(ok()))
    expect(JSON.stringify(second)).not.toContain('文件改动没有建计划')
    // …but another session starts with its own clean slate.
    const other = await nudge.stage(call('fs::write_file', dir, 's2'), nextWith(ok()))
    expect(JSON.stringify(other)).toContain('文件改动没有建计划')
  })

  it('appends a text block to a JSON-shaped result instead of corrupting it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-nudge-'))
    const nudge = createPlanNudgeStage(dir)
    const res = await nudge.stage(
      call('cmd::apply_patch', dir),
      nextWith({ content: [{ type: 'json', json: { ok: true } }] }),
    )
    expect(res.content).toHaveLength(2)
    expect(res.content[0]).toEqual({ type: 'json', json: { ok: true } })
    expect(res.content[1]).toEqual({ type: 'text', text: NO_PLAN_HINT })
  })
})
