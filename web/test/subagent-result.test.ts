import { describe, expect, it } from 'vitest'
import type { CallToolResult } from '@waw/shared-types'
import { isSubagentTool, parseSubagentResult } from '../src/lib/subagent-result'

function textResult(payload: unknown): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: typeof payload === 'string' ? payload : JSON.stringify(payload),
      },
    ],
  }
}

describe('isSubagentTool', () => {
  it('认 canonical 名与裸名', () => {
    expect(isSubagentTool('cmd::subagent')).toBe(true)
    expect(isSubagentTool('subagent')).toBe(true)
    expect(isSubagentTool('cmd::scheduler')).toBe(false)
  })
})

describe('parseSubagentResult', () => {
  it('前台派发：按任务汇总', () => {
    const outcome = parseSubagentResult(
      textResult({
        count: 2,
        results: [
          { id: 't1', ok: true, text: '完成 A' },
          { id: 't2', ok: false, error: '模型超时' },
        ],
      }),
    )
    expect(outcome?.kind).toBe('results')
    expect(outcome?.count).toBe(2)
    expect(outcome?.results).toHaveLength(2)
    expect(outcome?.results[1]).toEqual({ id: 't2', ok: false, error: '模型超时' })
  })

  it('后台派发：submitted + runId', () => {
    const outcome = parseSubagentResult(
      textResult({
        action: 'run',
        background: true,
        runId: 'run-9',
        submitted: true,
        count: 1,
      }),
    )
    expect(outcome).toMatchObject({ kind: 'submitted', count: 1, runId: 'run-9' })
    expect(outcome?.results).toEqual([])
  })

  it('status 查询：status + results', () => {
    const outcome = parseSubagentResult(
      textResult({
        action: 'status',
        runId: 'run-9',
        status: 'done',
        results: [{ id: 't1', ok: true, text: 'ok' }],
      }),
    )
    expect(outcome?.kind).toBe('status')
    expect(outcome?.status).toBe('done')
    expect(outcome?.runId).toBe('run-9')
  })

  it('支持 json 类型的 content', () => {
    const result: CallToolResult = {
      content: [{ type: 'json', json: { count: 1, results: [{ id: 't1', ok: true }] } }],
    }
    expect(parseSubagentResult(result)?.count).toBe(1)
  })

  it('非 JSON / 截断 / 无结果字段 → null（回落通用工具卡）', () => {
    expect(parseSubagentResult(textResult('{ "count": 2, "results": [{"'))).toBeNull()
    expect(parseSubagentResult(textResult('纯文本结果'))).toBeNull()
    expect(parseSubagentResult(textResult({ something: 'else' }))).toBeNull()
    expect(parseSubagentResult(undefined)).toBeNull()
  })
})
