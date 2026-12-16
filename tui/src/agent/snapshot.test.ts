import { describe, expect, it } from 'vitest'
import { coalesceBlocks } from './snapshot.js'

describe('coalesceBlocks', () => {
  it('pairs parallel same-name tool blocks by callId rather than overwriting the last run', () => {
    const blocks = coalesceBlocks([
      { kind: 'tool', name: 'fs::read_file', status: 'run', callId: 'c1', note: 'a.ts' },
      { kind: 'tool', name: 'fs::read_file', status: 'run', callId: 'c2', note: 'b.ts' },
      { kind: 'tool', name: 'fs::read_file', status: 'done', callId: 'c1', output: 'A' },
      { kind: 'tool', name: 'fs::read_file', status: 'done', callId: 'c2', output: 'B' },
    ])
    expect(blocks).toHaveLength(2)
    expect(blocks[0]).toMatchObject({ kind: 'tool', callId: 'c1', status: 'done', output: 'A' })
    expect(blocks[1]).toMatchObject({ kind: 'tool', callId: 'c2', status: 'done', output: 'B' })
  })
})
