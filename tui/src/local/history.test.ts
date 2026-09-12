import { describe, expect, it, afterAll } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rm } from 'node:fs/promises'
import { saveSession, listSessions, loadSession, titleFrom } from './history.js'

const cfgDir = join(tmpdir(), `tui-history-${Date.now()}`)

describe('history', () => {
  it('titleFrom trims to 40 chars', () => {
    expect(titleFrom('  部署当前服务到生产环境  ')).toBe('部署当前服务到生产环境')
    expect(titleFrom('a'.repeat(60)).length).toBe(40)
  })

  it('saves and loads a session', async () => {
    await saveSession(cfgDir, {
      meta: { id: 's1', title: 'title', createdAt: 1, updatedAt: 2, workspaceRoot: 'D:/ws' },
      messages: [{ role: 'user', content: 'hi' }],
      blocks: [{ kind: 'user', text: 'hi' }],
    })
    const loaded = await loadSession(cfgDir, 's1')
    expect(loaded?.meta.title).toBe('title')
    expect(loaded?.messages[0]).toEqual({ role: 'user', content: 'hi' })
    expect(loaded?.blocks[0]).toEqual({ kind: 'user', text: 'hi' })
  })

  it('lists sessions newest-first', async () => {
    await saveSession(cfgDir, {
      meta: { id: 'a', title: 'a', createdAt: 1, updatedAt: 5, workspaceRoot: '.' },
      messages: [],
      blocks: [],
    })
    await saveSession(cfgDir, {
      meta: { id: 'b', title: 'b', createdAt: 2, updatedAt: 9, workspaceRoot: '.' },
      messages: [],
      blocks: [],
    })
    const list = await listSessions(cfgDir)
    expect(list[0]?.id).toBe('b')
  })

  it('returns null for a missing session', async () => {
    expect(await loadSession(cfgDir, 'nope')).toBeNull()
  })
})

afterAll(async () => {
  await rm(cfgDir, { recursive: true, force: true })
})
