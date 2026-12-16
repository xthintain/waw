import { describe, expect, it, afterAll } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFile, rm } from 'node:fs/promises'
import {
  deleteSessionFile,
  saveSession,
  listSessions,
  loadSession,
  recoverDraft,
  repairStaleRuns,
  titleFrom,
} from './history.js'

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

  it('deleteSessionFile removes the JSONL and is idempotent', async () => {
    await saveSession(cfgDir, {
      meta: { id: 'del-me', title: 'bye', createdAt: 1, updatedAt: 2, workspaceRoot: '.' },
      messages: [],
      blocks: [],
    })
    expect(await loadSession(cfgDir, 'del-me')).not.toBeNull()
    await deleteSessionFile(cfgDir, 'del-me')
    expect(await loadSession(cfgDir, 'del-me')).toBeNull()
    await expect(deleteSessionFile(cfgDir, 'del-me')).resolves.toBeUndefined()
  })

  it('carries the configuration in the header, so listing it needs no transcript', async () => {
    await saveSession(cfgDir, {
      meta: {
        id: 'cfg1',
        title: 'configured',
        createdAt: 1,
        updatedAt: 3,
        workspaceRoot: 'D:/ws',
        config: {
          model: 'deepseek-ai/DeepSeek-V4-Flash-0731',
          reasoningEffort: 'high',
          contextTokens: 128_000,
          chipOrder: ['model', 'reasoning'],
          panes: [{ id: 'tools', title: 'tools', edge: 'right' }],
        },
      },
      messages: [],
      blocks: [],
    })
    const list = await listSessions(cfgDir)
    const row = list.find((m) => m.id === 'cfg1')
    expect(row?.config?.reasoningEffort).toBe('high')
    expect(row?.config?.chipOrder).toEqual(['model', 'reasoning'])
    const loaded = await loadSession(cfgDir, 'cfg1')
    expect(loaded?.meta.config?.model).toBe('deepseek-ai/DeepSeek-V4-Flash-0731')
    expect(loaded?.meta.config?.panes).toEqual([{ id: 'tools', title: 'tools', edge: 'right' }])
  })

  it('sanitizes a corrupt configuration instead of failing to load the session', async () => {
    await saveSession(cfgDir, {
      meta: {
        id: 'bad1',
        title: 'bad',
        createdAt: 1,
        updatedAt: 1,
        workspaceRoot: '.',
        // Hand-edited / older file: wrong types everywhere.
        config: {
          model: 42,
          reasoningEffort: 'ultra',
          contextTokens: -1,
          chipOrder: ['model', 7],
          panes: [{ id: 'tools' }, { nope: true }],
        } as never,
      },
      messages: [],
      blocks: [],
    })
    const loaded = await loadSession(cfgDir, 'bad1')
    expect(loaded?.meta.config).toEqual({
      model: '',
      reasoningEffort: 'off',
      contextTokens: 0,
      chipOrder: ['model'],
      panes: [],
    })
  })

  it('repairs a run a dead host left running, closing its open tool card', async () => {
    await saveSession(cfgDir, {
      meta: {
        id: 'stale-run',
        title: 'stale',
        createdAt: 1,
        updatedAt: 10,
        workspaceRoot: '.',
        run: { status: 'running' },
      },
      messages: [{ role: 'user', content: 'go' }],
      blocks: [
        { kind: 'user', text: 'go' },
        { kind: 'tool', name: 'shell::exec', status: 'run', callId: 'c1' },
      ],
    })
    expect(await repairStaleRuns(cfgDir)).toEqual([{ sessionId: 'stale-run', status: 'running' }])
    const loaded = await loadSession(cfgDir, 'stale-run')
    expect(loaded?.meta.run?.status).toBe('interrupted')
    const tool = loaded?.blocks.find((block) => block.kind === 'tool')
    expect(tool && tool.kind === 'tool' ? tool.status : null).toBe('err')
    expect(tool && tool.kind === 'tool' ? tool.output : '').toMatch(/宿主重启/)
    // The repair must not reshuffle the sidebar.
    expect(loaded?.meta.updatedAt).toBe(10)
  })

  it('keeps an in-flight draft beside the transcript, never inside it', async () => {
    await saveSession(cfgDir, {
      meta: { id: 'drafting', title: 'drafting', createdAt: 1, updatedAt: 2, workspaceRoot: '.' },
      messages: [{ role: 'user', content: 'go' }],
      blocks: [{ kind: 'user', text: 'go' }],
      draft: '正在写的第一段',
    })
    const loaded = await loadSession(cfgDir, 'drafting')
    expect(loaded?.draft).toBe('正在写的第一段')
    // A transcript must only hold confirmed lines: a client that reloads mid-run
    // would otherwise draw the draft and then the same text when the turn commits.
    expect(loaded?.blocks).toHaveLength(1)
    expect(loaded?.messages).toHaveLength(1)
    // The header stays small: listing sessions reads only the first line.
    const firstLine = (await readFile(join(cfgDir, 'sessions', 'drafting.jsonl'), 'utf8')).split(
      '\n',
    )[0]
    expect(firstLine).not.toContain('正在写的第一段')
  })

  it('promotes a crashed draft into the answer so far, notes where it ends', async () => {
    const recovered = recoverDraft({
      meta: { id: 'x', title: 'x', createdAt: 1, updatedAt: 2, workspaceRoot: '.' },
      messages: [{ role: 'user', content: 'go' }],
      blocks: [{ kind: 'user', text: 'go' }],
      draft: '第一段。\n第二段写到一半',
    })
    expect(recovered.draft).toBeUndefined()
    expect(recovered.messages.at(-1)).toEqual({
      role: 'assistant',
      content: '第一段。\n第二段写到一半',
    })
    expect(recovered.blocks.slice(1)).toEqual([
      { kind: 'text', text: '第一段。\n第二段写到一半' },
      expect.objectContaining({
        kind: 'meta',
        text: '(宿主中断：以上为已生成的部分回答)',
        metaKind: 'notice',
        notice: expect.objectContaining({
          kind: 'host-restart',
          severity: 'info',
          title: '宿主中断',
        }),
      }),
    ])
    // No draft, nothing to promote: the same object comes back untouched.
    const untouched = {
      meta: { id: 'y', title: 'y', createdAt: 1, updatedAt: 2, workspaceRoot: '.' },
      messages: [],
      blocks: [],
    }
    expect(recoverDraft(untouched)).toBe(untouched)
  })

  it('a killed run keeps the text it had written, and the file loses the draft', async () => {
    await saveSession(cfgDir, {
      meta: {
        id: 'killed',
        title: 'killed',
        createdAt: 1,
        updatedAt: 10,
        workspaceRoot: '.',
        run: { status: 'running' },
      },
      messages: [{ role: 'user', content: 'go' }],
      blocks: [{ kind: 'user', text: 'go' }],
      draft: '半截正文',
    })
    expect(await repairStaleRuns(cfgDir)).toEqual([{ sessionId: 'killed', status: 'running' }])
    const loaded = await loadSession(cfgDir, 'killed')
    // Promoted into the transcript (so every reader, paged or not, sees it) …
    expect(loaded?.blocks.some((b) => b.kind === 'text' && b.text === '半截正文')).toBe(true)
    // … and into the model's history, so a continued turn builds on it.
    expect(loaded?.messages.at(-1)).toEqual({ role: 'assistant', content: '半截正文' })
    // … while the draft itself is gone: a promoted answer must not be promoted twice.
    expect(loaded?.draft).toBeUndefined()
    expect(loaded?.meta.run?.status).toBe('interrupted')
  })

  it('closes an open tool card even when the header has no run record', async () => {
    await saveSession(cfgDir, {
      meta: { id: 'no-run-header', title: 'old', createdAt: 1, updatedAt: 3, workspaceRoot: '.' },
      messages: [],
      blocks: [{ kind: 'tool', name: 'misc::ask_human', status: 'run', callId: 'c9' }],
    })
    // Card settled, but there was no run to resume: not a candidate.
    expect(await repairStaleRuns(cfgDir)).toEqual([])
    const loaded = await loadSession(cfgDir, 'no-run-header')
    // No `run` existed, so none is invented: only the card is settled.
    expect(loaded?.meta.run).toBeUndefined()
    const tool = loaded?.blocks.find((block) => block.kind === 'tool')
    expect(tool && tool.kind === 'tool' ? tool.status : null).toBe('err')
  })

  it('keeps a parked question answerable by only changing the status', async () => {
    await saveSession(cfgDir, {
      meta: {
        id: 'parked',
        title: 'parked',
        createdAt: 1,
        updatedAt: 1,
        workspaceRoot: '.',
        run: { status: 'awaiting_hitl', hitl: { id: 'h1', callId: 'c1', prompt: 'run it?' } },
      },
      messages: [],
      blocks: [],
    })
    await repairStaleRuns(cfgDir)
    const loaded = await loadSession(cfgDir, 'parked')
    expect(loaded?.meta.run).toEqual({
      status: 'interrupted',
      hitl: { id: 'h1', callId: 'c1', prompt: 'run it?' },
    })
  })

  it('leaves a finished run alone', async () => {
    await saveSession(cfgDir, {
      meta: {
        id: 'finished',
        title: 'done',
        createdAt: 1,
        updatedAt: 1,
        workspaceRoot: '.',
        run: { status: 'done' },
      },
      messages: [],
      blocks: [],
    })
    expect(await repairStaleRuns(cfgDir)).toEqual([])
    const loaded = await loadSession(cfgDir, 'finished')
    expect(loaded?.meta.run?.status).toBe('done')
  })

  it('reads a session written before the config field existed', async () => {
    const legacy = join(cfgDir, 'sessions', 'legacy.jsonl')
    const { mkdir, writeFile } = await import('node:fs/promises')
    await mkdir(join(cfgDir, 'sessions'), { recursive: true })
    await writeFile(
      legacy,
      JSON.stringify({
        meta: { id: 'legacy', title: 'old', createdAt: 1, updatedAt: 1, workspaceRoot: '.' },
      }),
    )
    const loaded = await loadSession(cfgDir, 'legacy')
    expect(loaded?.meta.title).toBe('old')
    expect(loaded?.meta.config).toBeUndefined()
  })
})

afterAll(async () => {
  await rm(cfgDir, { recursive: true, force: true })
})
