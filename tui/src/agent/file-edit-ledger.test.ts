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

  it('lists an unknown-delta write without inventing +0 -0', () => {
    const ledger = new FileEditLedger()
    ledger.record('src/a.ts', 12, 3)
    ledger.recordUnknown('switch-inventory/neigh90.txt')
    expect(ledger.formatMeta()).toBe(
      ['改动文件：', '  src/a.ts  +12 -3', '  switch-inventory/neigh90.txt'].join('\n'),
    )
    expect(ledger.entries()).toEqual([
      { path: 'src/a.ts', added: 12, removed: 3, updatedAt: expect.any(Number) },
      {
        path: 'switch-inventory/neigh90.txt',
        added: 0,
        removed: 0,
        unknown: true,
        updatedAt: expect.any(Number),
      },
    ])
  })

  it('keeps a path unknown once any of its writes was unmeasurable', () => {
    const ledger = new FileEditLedger()
    ledger.recordUnknown('x.sh')
    ledger.record('x.sh', 5, 1)
    expect(ledger.entries()[0]?.unknown).toBe(true)
    expect(ledger.formatMeta()).toBe(['改动文件：', '  x.sh'].join('\n'))
  })
})

describe('applySnapshot', () => {
  const plain = (entries: ReturnType<FileEditLedger['entries']>) =>
    entries.map(({ path, added, removed }) => ({ path, added, removed }))

  it('replaces the guessed rows for measured paths and leaves the rest', () => {
    const ledger = new FileEditLedger()
    ledger.record('src/a.ts', 3, 3)
    ledger.record('outside.txt', 2, 0)

    ledger.applySnapshot([
      { path: 'src/a.ts', added: 7, removed: 1 },
      { path: 'src/new.ts', added: 2, removed: 0 },
    ])

    expect(plain(ledger.entries())).toEqual([
      { path: 'outside.txt', added: 2, removed: 0 },
      { path: 'src/a.ts', added: 7, removed: 1 },
      { path: 'src/new.ts', added: 2, removed: 0 },
    ])
  })

  it('resolves an unknown row when the snapshot counted the file', () => {
    const ledger = new FileEditLedger()
    ledger.recordUnknown('script/out.txt')

    ledger.applySnapshot([{ path: 'script/out.txt', added: 4, removed: 1 }])

    expect(ledger.entries()[0]).toMatchObject({ added: 4, removed: 1 })
    expect(ledger.entries()[0]?.unknown).toBeUndefined()
  })

  it('keeps a row unknown when the snapshot could not count it either', () => {
    const ledger = new FileEditLedger()
    ledger.recordUnknown('bin/app')

    ledger.applySnapshot([{ path: 'bin/app', added: 0, removed: 0, unknown: true }])

    expect(ledger.formatMeta()).toBe(['改动文件：', '  bin/app'].join('\n'))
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
