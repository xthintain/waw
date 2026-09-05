import { describe, expect, it } from 'vitest'
import { inspectTurnEnd, WAW_TURN_END_JSON, WAW_TURN_END_TAG } from '@waw/shared-types'
import { TurnEndTokenGate } from '../src/agents/turn-end-protocol'

describe('turn-end contract', () => {
  it('识别末行 JSON 并裁掉契约', () => {
    const raw = `分析完毕。\n${WAW_TURN_END_JSON}`
    expect(inspectTurnEnd(raw)).toEqual({ visible: '分析完毕。', ended: true })
  })

  it('识别标签形式', () => {
    const raw = `ok\n${WAW_TURN_END_TAG}`
    expect(inspectTurnEnd(raw).ended).toBe(true)
    expect(inspectTurnEnd(raw).visible).toBe('ok')
  })

  it('无契约不结束', () => {
    expect(inspectTurnEnd('继续核对文件。')).toEqual({ visible: '继续核对文件。', ended: false })
  })

  it('契约不要求位于末行，命中后裁掉后续内容', () => {
    expect(inspectTurnEnd(`完成 ${WAW_TURN_END_JSON} 后续内容`)).toEqual({
      visible: '完成',
      ended: true,
    })
  })

  it('流式分片拼出 JSON 后不再吐给 UI', () => {
    const g = new TurnEndTokenGate()
    const a = g.push('结论。\n')
    expect(a.ended).toBe(false)
    // 末尾换行可能是契约前缀 `\n{...}`，先扣住
    expect(a.emit).toBe('结论。')
    let rest = ''
    for (const ch of WAW_TURN_END_JSON) {
      const r = g.push(ch)
      rest += r.emit
      if (r.ended) break
    }
    const end = g.flush()
    expect(g.ended || end.ended).toBe(true)
    expect(rest).toBe('')
    expect(end.emit).toBe('')
  })
})
