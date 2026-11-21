import { describe, expect, it, vi } from 'vitest'
import { itemActions, type ItemActionProps } from './item-actions'
import type { RowMenuEntry } from './row-menu'

const noop = () => {}
const callbacks = {
  onRename: vi.fn(noop),
  onPin: vi.fn(noop),
  onArchive: vi.fn(noop),
  onDelete: vi.fn(noop),
}

function ids(entries: RowMenuEntry[]): string[] {
  return entries.map((entry) => (entry === 'separator' ? '|' : entry.id))
}

function labels(entries: RowMenuEntry[]): string[] {
  return entries.flatMap((entry) => (entry === 'separator' ? [] : [entry.label]))
}

const session: ItemActionProps = { pinned: false, archived: false, ...callbacks }

describe('itemActions', () => {
  it('orders a session menu as rename, pin, archive, delete', () => {
    const entries = itemActions(session)
    expect(ids(entries)).toEqual(['rename', 'pin', 'archive', '|', 'delete'])
    expect(labels(entries)).toEqual(['重命名', '置顶', '归档', '删除'])
    const deleteEntry = entries.find((entry) => entry !== 'separator' && entry.id === 'delete')
    expect(deleteEntry).toMatchObject({ danger: true })
  })

  it('adds the project-only commands above the separator', () => {
    const entries = itemActions({
      ...session,
      onConvertTree: noop,
      onNodeTree: noop,
      onNewChat: noop,
    })
    expect(ids(entries)).toEqual([
      'convert-tree',
      'node-tree',
      'new-chat',
      '|',
      'rename',
      'pin',
      'archive',
      '|',
      'delete',
    ])
  })

  it('names the toggle after the current state', () => {
    expect(labels(itemActions({ ...session, pinned: true }))).toContain('取消置顶')
    expect(labels(itemActions({ ...session, archived: true }))).toContain('取消归档')
  })

  it('wires each entry to its own callback', () => {
    const own = {
      pinned: false,
      archived: false,
      onRename: vi.fn(noop),
      onPin: vi.fn(noop),
      onArchive: vi.fn(noop),
      onDelete: vi.fn(noop),
      onNewChat: vi.fn(noop),
    }
    const entries = itemActions(own)
    const action = (id: string) => {
      const entry = entries.find((item) => item !== 'separator' && item.id === id)
      if (!entry || entry === 'separator') throw new Error(`missing ${id}`)
      entry.onSelect()
    }
    action('rename')
    action('pin')
    action('archive')
    action('delete')
    expect(own.onRename).toHaveBeenCalledOnce()
    expect(own.onPin).toHaveBeenCalledOnce()
    expect(own.onArchive).toHaveBeenCalledOnce()
    expect(own.onDelete).toHaveBeenCalledOnce()
  })
})
