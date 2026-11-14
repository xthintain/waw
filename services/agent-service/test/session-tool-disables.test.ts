import { describe, expect, it } from 'vitest'
import { SessionToolDisableStore } from '../src/business/tools/surface/session-tool-disables'

describe('SessionToolDisableStore', () => {
  it('禁用 read_image 别名后 isReadImageDisabled 为 true', () => {
    const store = new SessionToolDisableStore()
    store.disable('s1', ['read_image'])
    expect(store.isReadImageDisabled('s1')).toBe(true)
    expect(store.isDisabled('s1', 'workspace::read_image')).toBe(true)
    expect(store.isReadImageDisabled('s2')).toBe(false)
  })

  it('enable 别名清掉 canonical 名', () => {
    const store = new SessionToolDisableStore()
    store.disable('s1', ['workspace::read_image'])
    store.enable('s1', ['read_image'])
    expect(store.isReadImageDisabled('s1')).toBe(false)
    expect(store.list('s1')).toEqual([])
  })
})
