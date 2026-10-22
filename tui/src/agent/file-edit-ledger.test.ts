import { describe, expect, it } from 'vitest'
import { countPatchLineDelta, FileEditLedger } from './file-edit-ledger.js'

describe('FileEditLedger', () => {
  it('formats relative paths with +added -removed', () => {
    const ledger = new FileEditLedger()
    ledger.record('src/a.ts', 12, 3)
    ledger.record('src/b.ts', 5, 0)
    expect(ledger.formatMeta()).toBe(
      ['改动文件：', '  src/a.ts  +12 -3', '  src/b.ts  +5 -0'].join('\n'),
    )
  })

  it('merges repeated edits on the same path', () => {
    const ledger = new FileEditLedger()
    ledger.recordLineRewrite('x.ts', 10, 15)
    ledger.recordLineRewrite('x.ts', 15, 12)
    expect(ledger.formatMeta()).toBe(['改动文件：', '  x.ts  +5 -3'].join('\n'))
  })

  it('returns null when empty', () => {
    expect(new FileEditLedger().formatMeta()).toBeNull()
  })
})

describe('countPatchLineDelta', () => {
  it('counts content +/- lines and ignores headers', () => {
    const patch = [
      '*** Begin Patch',
      '*** Update File: src/a.ts',
      '@@',
      '-old',
      '-gone',
      '+new',
      '+line',
      '+extra',
      '*** End Patch',
    ].join('\n')
    expect(countPatchLineDelta(patch)).toEqual({ added: 3, removed: 2 })
  })
})
