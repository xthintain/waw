import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { CallToolResult, ToolContext } from '../../types.js'
import { ToolRegistry } from '../../tool-registry.js'
import { createReportService } from '../../../report/service.js'
import { registerDesktopReportTools, REPORT_TOOL } from './report.js'

function harness(): { root: string; handler: ReturnType<ToolRegistry['get']> } {
  const root = mkdtempSync(join(tmpdir(), 'waw-report-tool-'))
  const registry = new ToolRegistry()
  registerDesktopReportTools(
    registry,
    createReportService(root, () => {}),
  )
  return { root, handler: registry.get(REPORT_TOOL) }
}

function ctx(root: string): ToolContext {
  return {
    requestId: 'test',
    signal: new AbortController().signal,
    workspaceRoot: root,
    sessionId: 's1',
  }
}

function json(result: CallToolResult): Record<string, unknown> {
  const first = result.content[0]
  if (!first) return {}
  return JSON.parse('text' in first ? first.text : JSON.stringify(first.json)) as Record<
    string,
    unknown
  >
}

describe('ui::report tool', () => {
  it('is advertised as a built-in ui tool', () => {
    const { handler } = harness()
    expect(handler?.definition).toMatchObject({
      name: 'ui::report',
      source: 'builtin',
      category: 'ui',
    })
  })

  it('opens, steps and lists one block', async () => {
    const { root, handler } = harness()
    if (!handler) throw new Error('not registered')

    const opened = json(
      await handler.handler(
        { op: 'open', report: 'build', title: '构建', note: '编译中' },
        ctx(root),
      ),
    )
    expect(opened).toMatchObject({ ok: true, report: { id: 'build', status: 'running' } })

    await handler.handler(
      { op: 'step', report: 'build', key: 'compile', label: '编译', state: 'done' },
      ctx(root),
    )
    const listed = json(await handler.handler({ op: 'list' }, ctx(root)))
    expect(listed).toMatchObject({
      ok: true,
      count: 1,
      reports: [{ id: 'build', progress: '1/1' }],
    })
  })

  it('updates a result block in place', async () => {
    const { root, handler } = harness()
    if (!handler) throw new Error('not registered')
    await handler.handler({ op: 'open', report: 'deploy', title: '部署' }, ctx(root))
    await handler.handler(
      {
        op: 'update',
        report: 'deploy',
        status: 'done',
        summary: '三个服务已更新。',
        facts: [{ label: '变更', value: '3', tone: 'ok' }],
      },
      ctx(root),
    )
    const got = json(await handler.handler({ op: 'get', report: 'deploy' }, ctx(root)))
    const reports = got.reports as Array<Record<string, unknown>>
    expect(reports[0]).toMatchObject({
      id: 'deploy',
      status: 'done',
      summary: '三个服务已更新。',
      facts: [{ label: '变更', value: '3', tone: 'ok' }],
    })
  })

  it('answers an unknown op and a missing block with an error result', async () => {
    const { root, handler } = harness()
    if (!handler) throw new Error('not registered')
    const unknown = await handler.handler({ op: 'nope' }, ctx(root))
    expect(unknown.isError).toBe(true)
    const missing = await handler.handler({ op: 'update', report: 'ghost' }, ctx(root))
    expect(missing.isError).toBe(true)
    expect(json(missing).error).toContain('ghost')
  })
})
