import { describe, expect, it } from 'vitest'
import type { ToolCard } from '../types'
import { actDescription, batchSummary, batchTone } from './tool-batch-summary'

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
  it('describes only the newest call and counts the earlier ones', () => {
    const rows = [
      tool({ id: 'a', name: 'fs::read_file', description: '找清单挂载点' }),
      tool({ id: 'b', name: 'cmd::apply_patch', description: '拆成一条轨' }),
      tool({ id: 'c', name: 'shell::exec', description: '跑测试' }),
    ]
    const summary = batchSummary(rows)
    expect([summary.latest?.name, summary.latest?.description]).toEqual(['shell::exec', '跑测试'])
    expect(summary.extra).toBe(2)
  })

  it('leaves a single call without an overflow count', () => {
    const summary = batchSummary([tool({ id: 'a', description: '单条' })])
    expect(summary.latest?.description).toBe('单条')
    expect(summary.extra).toBe(0)
  })

  it('has nothing to say about an empty batch', () => {
    expect(batchSummary([])).toEqual({ latest: null, extra: 0 })
  })
})

describe('batchTone', () => {
  it('lets a later call replace an earlier failure', () => {
    const rows = [
      tool({ id: 'a', status: 'error' }),
      tool({ id: 'b', status: 'done' }),
      tool({ id: 'c', status: 'done' }),
    ]
    expect(batchTone(rows)).toBe('ok')
  })

  it('still reports a failure on the newest call', () => {
    const rows = [tool({ id: 'a', status: 'done' }), tool({ id: 'b', status: 'error' })]
    expect(batchTone(rows)).toBe('err')
  })

  it('keeps running while any call is in flight, whatever the newest one says', () => {
    const rows = [tool({ id: 'a', status: 'running' }), tool({ id: 'b', status: 'error' })]
    expect(batchTone(rows)).toBe('run')
  })

  it('is done for settled calls and for an empty batch', () => {
    expect(batchTone([tool({ id: 'a' })])).toBe('ok')
    expect(batchTone([])).toBe('ok')
  })
})
