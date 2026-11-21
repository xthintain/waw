import { describe, expect, it } from 'vitest'
import type { DesignTree } from '@waw/shared-types'
import { designTextRows } from './design-tree-text'

function tree(): DesignTree {
  const at = '2026-01-01T00:00:00.000Z'
  const node = (id: string, parentId: string | null, title: string, order: number) => ({
    id,
    parentId,
    kind: 'capability' as const,
    title,
    tag: 'x',
    status: 'pending' as const,
    order,
    createdAt: at,
    updatedAt: at,
  })
  return {
    id: 't',
    sessionId: 's',
    title: 'T',
    status: 'active',
    revision: 1,
    createdAt: at,
    updatedAt: at,
    nodes: [
      node('b', 'm1', 'second', 1),
      node('m1', null, 'module', 0),
      node('a', 'm1', 'first', 0),
      node('a1', 'a', 'leaf', 0),
    ],
  }
}

describe('designTextRows', () => {
  it('walks depth-first in sibling order with tree connectors', () => {
    const rows = designTextRows(tree())
    expect(rows.map((row) => row.node.id)).toEqual(['m1', 'a', 'a1', 'b'])
    expect(rows.map((row) => row.guide)).toEqual(['', '', '│  ', ''])
    expect(rows.map((row) => row.prefix)).toEqual(['', '├─ ', '└─ ', '└─ '])
    expect(rows.map((row) => row.depth)).toEqual([0, 1, 2, 1])
  })

  it('gives a root no guide, and its children no leftover bar', () => {
    const rows = designTextRows(tree())
    expect(rows[0]).toMatchObject({ guide: '', prefix: '', root: true })
    expect(rows[1]).toMatchObject({ guide: '', prefix: '├─ ', root: false })
    expect(rows[3]).toMatchObject({ guide: '', prefix: '└─ ', root: false })
  })
})
