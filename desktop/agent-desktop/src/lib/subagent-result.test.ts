import { describe, expect, it } from 'vitest'
import { firstLine, parseSubagentResult } from './subagent-result'

describe('parseSubagentResult', () => {
  it('reads a foreground dispatch', () => {
    const report = parseSubagentResult(
      JSON.stringify({
        count: 2,
        results: [
          { id: 'sub-1', ok: true, text: '找到 3 处调用\n细节略' },
          { id: 'sub-2', ok: false, error: 'aborted' },
        ],
      }),
    )
    expect(report).toMatchObject({ kind: 'finished', count: 2 })
    if (report.kind !== 'finished') return
    expect(report.children[0]).toMatchObject({ id: 'sub-1', ok: true })
    expect(report.children[1]).toMatchObject({ id: 'sub-2', ok: false, error: 'aborted' })
  })

  it('reads a background dispatch as a run id, not as a result', () => {
    expect(
      parseSubagentResult(
        JSON.stringify({ action: 'run', background: true, runId: 'r1', submitted: true, count: 3 }),
      ),
    ).toEqual({ kind: 'background', runId: 'r1', count: 3 })
  })

  it('reads a status/wait poll', () => {
    expect(
      parseSubagentResult(
        JSON.stringify({ action: 'status', runId: 'r1', status: 'running', results: [] }),
      ),
    ).toMatchObject({ kind: 'status', runId: 'r1', status: 'running' })
  })

  it('falls back to raw for text errors and truncated JSON', () => {
    expect(parseSubagentResult('subagent 失败: boom')).toEqual({ kind: 'raw' })
    expect(parseSubagentResult('{"count":2,"results":[{"id":"sub-1","ok":tr')).toEqual({
      kind: 'raw',
    })
    expect(parseSubagentResult('')).toEqual({ kind: 'raw' })
  })

  it('names an anonymous child by position', () => {
    const report = parseSubagentResult(JSON.stringify({ results: [{ ok: true, text: 'x' }] }))
    expect(report).toMatchObject({ kind: 'finished' })
    if (report.kind !== 'finished') return
    expect(report.children[0]!.id).toBe('sub-1')
  })
})

describe('firstLine', () => {
  it('takes the first non-empty line and bounds it', () => {
    expect(firstLine('\n\n第一行\n第二行')).toBe('第一行')
    expect(firstLine(undefined)).toBe('')
    expect(firstLine('x'.repeat(200), 10)).toBe(`${'x'.repeat(9)}…`)
  })
})
