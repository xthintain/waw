/**
 * Backwards pagination over a stored transcript (`GET /sessions/history`).
 *
 * The desktop opens a long conversation at its tail and asks for older pages as
 * the user scrolls up. The page math is easy to get subtly wrong at the edges
 * (the first page, the last page, a cursor past the end), and a wrong cursor
 * silently shows the same page twice — so it is tested away from HTTP.
 */
import { describe, expect, it } from 'vitest'
import { pageBlocks } from '../src/local/history.js'

const blocks = Array.from({ length: 10 }, (_, i) => i)

describe('pageBlocks', () => {
  it('returns the tail when no cursor is given', () => {
    const page = pageBlocks(blocks, 4)
    expect(page.blocks).toEqual([6, 7, 8, 9])
    expect(page).toMatchObject({ start: 6, end: 10, total: 10, hasMore: true, before: 6 })
  })

  it('walks backwards page by page and stops at the beginning', () => {
    const last = pageBlocks(blocks, 4)
    const middle = pageBlocks(blocks, 4, last.before)
    expect(middle.blocks).toEqual([2, 3, 4, 5])
    const first = pageBlocks(blocks, 4, middle.before)
    expect(first.blocks).toEqual([0, 1])
    expect(first.hasMore).toBe(false)
    expect(first.before).toBeUndefined()
  })

  it('clamps the page size and tolerates a cursor past the end', () => {
    expect(pageBlocks(blocks, 0).blocks).toHaveLength(1)
    expect(pageBlocks(blocks, 10_000).blocks).toHaveLength(10)
    expect(pageBlocks(blocks, 4, 99)).toMatchObject({ start: 6, end: 10 })
  })

  it('handles an empty transcript without inventing a cursor', () => {
    expect(pageBlocks([], 4)).toEqual({
      blocks: [],
      start: 0,
      end: 0,
      total: 0,
      hasMore: false,
    })
  })
})
