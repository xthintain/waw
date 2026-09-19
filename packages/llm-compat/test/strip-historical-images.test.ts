import { describe, expect, it } from 'vitest'
import { stripHistoricalImages } from '../src/strip-historical-images'
import { prepareMessagesForWire } from '../src/flatten-tool-history'

const png = {
  type: 'image_url' as const,
  image_url: { url: 'data:image/png;base64,AAA', detail: 'auto' },
}

describe('stripHistoricalImages', () => {
  it('已完成回复之后：历史图全部丢掉，当前回合的图保留', () => {
    const out = stripHistoricalImages([
      {
        role: 'user',
        content: [{ type: 'text', text: '旧图' }, png],
      },
      { role: 'assistant', content: '看过了' },
      {
        role: 'user',
        content: [{ type: 'text', text: '新图' }, png],
      },
    ])
    expect(out).toEqual([
      { role: 'user', content: '旧图' },
      { role: 'assistant', content: '看过了' },
      {
        role: 'user',
        content: [{ type: 'text', text: '新图' }, png],
      },
    ])
  })

  it('纯图历史 user 消息直接删除', () => {
    const out = stripHistoricalImages([
      { role: 'user', content: [png] },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: '下一句' },
    ])
    expect(out).toEqual([
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: '下一句' },
    ])
  })

  it('最后一条是已完成助手：一张旧图都不留', () => {
    const out = stripHistoricalImages([
      { role: 'user', content: [png] },
      { role: 'assistant', content: '看完了' },
    ])
    expect(out).toEqual([{ role: 'assistant', content: '看完了' }])
    expect(JSON.stringify(out)).not.toContain('image_url')
  })

  it('工具连调时也只留最后一张图', () => {
    const older = {
      type: 'image_url' as const,
      image_url: { url: 'data:image/png;base64,OLD', detail: 'auto' },
    }
    const out = stripHistoricalImages([
      { role: 'user', content: [older] },
      { role: 'assistant', content: '上一轮' },
      { role: 'user', content: '再看这张' },
      {
        role: 'assistant',
        tool_calls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'workspace::read_image', arguments: '{}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'c1', content: '{"path":"/tmp/a.png"}' },
      { role: 'user', content: [png] },
    ])
    const imgs = out.flatMap((m) =>
      m.role === 'user' && Array.isArray(m.content)
        ? m.content.filter((p) => p.type === 'image_url')
        : [],
    )
    expect(imgs).toHaveLength(1)
    expect(imgs[0]?.image_url.url).toContain('AAA')
    expect(JSON.stringify(out)).not.toContain('OLD')
  })

  it('当前回合多张图只留最后一张', () => {
    const first = {
      type: 'image_url' as const,
      image_url: { url: 'data:image/png;base64,FIRST' },
    }
    const out = stripHistoricalImages([
      { role: 'assistant', content: '上一轮' },
      { role: 'user', content: [first] },
      { role: 'user', content: [png] },
    ])
    const urls = JSON.stringify(out)
    expect(urls).toContain('AAA')
    expect(urls).not.toContain('FIRST')
  })
})

describe('prepareMessagesForWire + strip images', () => {
  it('新用户回合不把历史 data URL 发给上游', () => {
    const out = prepareMessagesForWire([
      { role: 'user', content: [png] },
      { role: 'assistant', content: '已看' },
      { role: 'user', content: '继续' },
    ])
    expect(JSON.stringify(out)).not.toContain('image_url')
    expect(out.map((m) => m.role)).toEqual(['assistant', 'user'])
  })
})
