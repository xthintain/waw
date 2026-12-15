import { describe, expect, it } from 'vitest'
import {
  isConcurrentReadOnlyTool,
  partitionToolCalls,
  runWithConcurrency,
} from './tool-batch-scheduler.js'

describe('isConcurrentReadOnlyTool', () => {
  it('allows known read-only tools and blocks stateful/mutating tools', () => {
    expect(isConcurrentReadOnlyTool('fs::read_file')).toBe(true)
    expect(isConcurrentReadOnlyTool('fs::list_dir')).toBe(true)
    expect(isConcurrentReadOnlyTool('mem::search_nodes')).toBe(true)
    expect(isConcurrentReadOnlyTool('web::fetch')).toBe(true)

    expect(isConcurrentReadOnlyTool('shell::exec')).toBe(false)
    expect(isConcurrentReadOnlyTool('fs::write_file')).toBe(false)
    expect(isConcurrentReadOnlyTool('cmd::apply_patch')).toBe(false)
    expect(isConcurrentReadOnlyTool('tool::load')).toBe(false)
    expect(isConcurrentReadOnlyTool('workspace::switch')).toBe(false)
    expect(isConcurrentReadOnlyTool('mcp::unknown::tool')).toBe(false)
  })

  it('honors explicit definition.readOnly overrides', () => {
    expect(isConcurrentReadOnlyTool('custom::read', { name: 'custom::read', readOnly: true })).toBe(
      true,
    )
    expect(
      isConcurrentReadOnlyTool('fs::read_file', { name: 'fs::read_file', readOnly: false }),
    ).toBe(false)
  })
})

describe('partitionToolCalls', () => {
  it('groups 2+ consecutive read-only calls into parallel batches separated by serial barriers', () => {
    const calls = [
      { id: '1', tool: 'fs::read_file' },
      { id: '2', tool: 'fs::list_dir' },
      { id: '3', tool: 'shell::exec' },
      { id: '4', tool: 'fs::read_file' },
      { id: '5', tool: 'fs::write_file' },
      { id: '6', tool: 'web::fetch' },
      { id: '7', tool: 'web::search' },
    ]
    const batches = partitionToolCalls(calls, (c) => isConcurrentReadOnlyTool(c.tool))
    expect(batches).toEqual([
      { mode: 'parallel', calls: [calls[0], calls[1]] },
      { mode: 'serial', call: calls[2] },
      { mode: 'serial', call: calls[3] },
      { mode: 'serial', call: calls[4] },
      { mode: 'parallel', calls: [calls[5], calls[6]] },
    ])
  })
})

describe('runWithConcurrency', () => {
  it('caps in-flight workers and preserves input order', async () => {
    let active = 0
    let maxActive = 0
    const controller = new AbortController()
    const items = [40, 10, 30, 5, 20]

    const out = await runWithConcurrency(items, 2, controller.signal, async (delay, idx) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((r) => setTimeout(r, delay))
      active -= 1
      return `item-${idx}`
    })

    expect(maxActive).toBe(2)
    expect(out).toEqual(['item-0', 'item-1', 'item-2', 'item-3', 'item-4'])
  })

  it('stops launching queued items once aborted', async () => {
    const controller = new AbortController()
    const started: number[] = []

    const out = await runWithConcurrency([0, 1, 2, 3], 1, controller.signal, async (n) => {
      started.push(n)
      if (n === 1) controller.abort()
      return n * 10
    })

    expect(started).toEqual([0, 1])
    expect(out[0]).toBe(0)
    expect(out[1]).toBe(10)
    expect(out[2]).toBeUndefined()
    expect(out[3]).toBeUndefined()
  })
})
