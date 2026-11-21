import { describe, expect, it } from 'vitest'
import type { ToolCard } from '../types'
import { actDescription, batchSummary } from './tool-batch-summary'

function tool(patch: Partial<ToolCard> & Pick<ToolCard, 'id'>): ToolCard {
  return {
    name: 'shell::exec',
    description: '',
    status: 'done',
    args: '',
    result: '',
    ...patch,
  }
}

describe('actDescription', () => {
  it('keeps the raw tool name and the model description on one line', () => {
    const row = tool({ id: 'a', description: '  切换到  feature/login\n并跑测试 ' })
    expect(actDescription(row)).toBe('切换到 feature/login 并跑测试')
  })

  it('falls back to the call args when the model gave no description', () => {
    const row = tool({ id: 'a', args: '{"cmd":"pnpm test"}' })
    expect(actDescription(row)).toBe('{"cmd":"pnpm test"}')
  })

  it('returns an empty description rather than inventing one', () => {
    expect(actDescription(tool({ id: 'a' }))).toBe('')
  })
})

describe('batchSummary', () => {
  it('shows the first two calls and counts the rest', () => {
    const rows = [
      tool({ id: 'a', name: 'fs::read_file', description: '找清单挂载点' }),
      tool({ id: 'b', name: 'cmd::apply_patch', description: '拆成一条轨' }),
      tool({ id: 'c', name: 'shell::exec', description: '跑测试' }),
    ]
    const summary = batchSummary(rows)
    expect(summary.shown.map((act) => [act.name, act.description])).toEqual([
      ['fs::read_file', '找清单挂载点'],
      ['cmd::apply_patch', '拆成一条轨'],
    ])
    expect(summary.extra).toBe(1)
  })

  it('leaves a single call without an overflow count', () => {
    const summary = batchSummary([tool({ id: 'a', description: '单条' })])
    expect(summary.shown).toHaveLength(1)
    expect(summary.extra).toBe(0)
  })
})
