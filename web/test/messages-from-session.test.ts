// 从服务端加载的历史消息必须定稿：残留草稿的 streaming 思考块不能继续计时。
import { describe, expect, it } from 'vitest'
import type { SessionMessage } from '@waw/shared-types'
import { messagesFromSession } from '../src/lib/chat-stream-dispatch'

describe('messagesFromSession', () => {
  it('残留 in-progress 草稿的 streaming 思考块被定稿并带 finishedAt', () => {
    const list: SessionMessage[] = [
      {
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
        ],
      },
    ]
    const [msg] = messagesFromSession(list)
    expect(msg!.streaming).toBe(false)
    const block = msg!.blocks![0]!
    expect(block).toMatchObject({ kind: 'thinking', status: 'done' })
    // 不伪造结束时间：前端据此显示「已结束」，不展示 243621.1s 这类无意义耗时
    expect(block.kind === 'thinking' && block.finishedAt).toBeUndefined()
  })

  it('已完成消息保持原状', () => {
    const list: SessionMessage[] = [
      { id: 'm1', role: 'user', text: 'hi', createdAt: new Date().toISOString() },
    ]
    const out = messagesFromSession(list)
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ role: 'user', text: 'hi', streaming: false })
  })
})
