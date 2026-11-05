import { describe, expect, it } from 'vitest'
import { previewUserText } from './user-text'

describe('previewUserText', () => {
  it('leaves a short turn untouched', () => {
    expect(previewUserText('你好', 200)).toEqual({ text: '你好', clipped: false, total: 2 })
  })

  it('clips at 200 characters by default', () => {
    const result = previewUserText('字'.repeat(250))
    expect(result.clipped).toBe(true)
    expect(result.total).toBe(250)
    expect(Array.from(result.text)).toHaveLength(201)
    expect(result.text.endsWith('…')).toBe(true)
  })

  it('counts code points, not UTF-16 units', () => {
    const result = previewUserText('😀'.repeat(5), 3)
    expect(result.text).toBe('😀😀😀…')
  })
})
