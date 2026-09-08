import { describe, expect, it } from 'vitest'
import {
  SessionToolDisableStore,
  READ_IMAGE_ALIASES,
} from '../src/agent/tools/session-tool-disables.js'

describe('SessionToolDisableStore', () => {
  it('disable/enable/list 按会话隔离；enableAll 清空', () => {
    const s = new SessionToolDisableStore()
    s.disable('s1', ['a::t1'])
    s.disable('s2', ['b::t2'])
    expect(s.list('s1')).toEqual(['a::t1'])
    expect(s.list('s2')).toEqual(['b::t2'])
    expect(s.enable('s1', ['a::t1'])).toEqual(['a::t1'])
    expect(s.list('s1')).toEqual([])
    expect(s.enableAll('s2')).toEqual(['b::t2'])
    expect(s.list('s2')).toEqual([])
  })

  it('isDisabled 支持 read_image 全别名（含跨别名命中）', () => {
    const s = new SessionToolDisableStore()
    s.disable('s1', ['read_image'])
    for (const alias of READ_IMAGE_ALIASES) expect(s.isDisabled('s1', alias)).toBe(true)
    expect(s.isReadImageDisabled('s1')).toBe(true)
    expect(s.isReadImageDisabled('missing')).toBe(false)
  })
})
