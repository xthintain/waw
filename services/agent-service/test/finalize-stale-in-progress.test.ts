// 残留 in-progress 草稿收敛：服务端无活跃 run 时，遗留的 streaming thinking / running 工具块必须定稿，
// 否则重连/刷新后前端会按 startedAt 继续显示「思考中」并计时。
import { describe, expect, it } from 'vitest'
import type { SessionMessage } from '@waw/shared-types'
import { finalizeStaleInProgress } from '../src/business/ui-message-blocks'

function staleDraft(): SessionMessage {
  return {
    id: 'in-progress:req-1',
    role: 'assistant',
    text: '',
    createdAt: new Date().toISOString(),
    blocks: [
      {
        kind: 'thinking',
        id: 't1',
        text: '残留思考',
        status: 'streaming',
        startedAt: Date.now() - 243_621_000,
      },
      {
        kind: 'tool',
        run: {
          callId: 'c1',
          tool: 'shell::exec',
          args: {},
          status: 'running',
          startedAt: Date.now() - 1000,
        },
      },
    ],
  }
}

describe('finalizeStaleInProgress', () => {
  it('把 in-progress 草稿的 streaming thinking 与 running 工具块定稿', () => {
    const out = finalizeStaleInProgress([staleDraft()])
    const blocks = out[0]!.blocks!
    expect(blocks[0]).toMatchObject({ kind: 'thinking', status: 'done' })
    // 不伪造结束时间：残留草稿收敛后 finishedAt 保持空，前端显示「已结束」而非离谱耗时
    expect(blocks[0]!.kind === 'thinking' && blocks[0].finishedAt).toBeUndefined()
    expect(blocks[1]).toMatchObject({ kind: 'tool', run: { status: 'error' } })
  })

  it('不改动已完成消息与用户消息', () => {
    const done: SessionMessage = {
      id: 'm1',
      role: 'assistant',
      text: '已结束',
      createdAt: new Date().toISOString(),
      blocks: [
        {
          kind: 'thinking',
          id: 't2',
          text: '想完了',
          status: 'done',
          startedAt: 1,
          finishedAt: 2,
        },
      ],
    }
    const user: SessionMessage = {
      id: 'u1',
      role: 'user',
      text: 'hi',
      createdAt: new Date().toISOString(),
    }
    const input = [done, user]
    expect(finalizeStaleInProgress(input)).toBe(input)
  })
})
