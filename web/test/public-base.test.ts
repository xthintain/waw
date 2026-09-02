import { describe, expect, it } from 'vitest'
import { resolvePublicBase } from '../src/lib/public-base'

describe('resolvePublicBase', () => {
  it('空字符串回退到 /api（start:local 注入 VITE_API_URL="" 时）', () => {
    expect(resolvePublicBase('', '/api')).toBe('/api')
    expect(resolvePublicBase('   ', '/api')).toBe('/api')
  })

  it('undefined 回退', () => {
    expect(resolvePublicBase(undefined, '/api')).toBe('/api')
  })

  it('显式值保留', () => {
    expect(resolvePublicBase('/api', '/api')).toBe('/api')
    expect(resolvePublicBase('http://127.0.0.1:3000/api', '/api')).toBe('http://127.0.0.1:3000/api')
  })
})
