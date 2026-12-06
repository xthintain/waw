/**
 * `session::search_context` over the local transcripts.
 *
 * The interesting part is the ARCHIVE filter: the flag is not in a JSONL header
 * (archival is a sidebar decision kept in `meta.sqlite`), so the tool asks a port.
 * It used to report `archived: false` for every hit, which made `includeArchived`
 * a parameter with no effect on anything.
 */
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import type { CallToolResult, ToolContext } from '../../types.js'
import { registerDesktopSessionTools } from './session.js'
import { saveCompactionArchive } from '../../compaction-archive.js'

function json(res: CallToolResult): Record<string, unknown> {
  const first = res.content[0]
  return JSON.parse(first && first.type === 'text' ? first.text : '{}') as Record<string, unknown>
}

/** One session file per id, each holding a single matching user message. */
async function transcripts(ids: string[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'waw-search-ctx-'))
  const sessions = join(dir, 'sessions')
  await mkdir(sessions, { recursive: true })
  for (const id of ids) {
    // The on-disk shape: a `{meta}` header line, then one `{m}` per message.
    const header = { meta: { id, title: id, createdAt: 1, updatedAt: 2 } }
    const message = { m: { role: 'user', content: `needle in ${id}` } }
    await writeFile(
      join(sessions, `${id}.jsonl`),
      `${JSON.stringify(header)}\n${JSON.stringify(message)}\n`,
    )
  }
  return dir
}

function ports(configDir: string, archived: string[]): DesktopToolPorts {
  return {
    config: {} as DesktopToolPorts['config'],
    workspaceRoot: configDir,
    rootFor: () => configDir,
    configDir,
    shellPolicy: { whitelist: [], blacklist: [] },
    plugins: {} as DesktopToolPorts['plugins'],
    session: { getId: () => null, setTitle: () => {}, getTitle: () => '' },
    shellProxy: { get: () => ({ url: null, noProxy: null }), set: () => {} },
    disables: { list: () => [], disable: () => {}, enable: () => {} },
    shellCommands: { list: () => [], register: () => {} },
    models: { list: () => [] },
    archivedSessions: () => new Set(archived),
  }
}

const ctx: ToolContext = {
  requestId: 't',
  signal: new AbortController().signal,
  workspaceRoot: '/w',
}

async function search(configDir: string, archived: string[], args: Record<string, unknown>) {
  const registry = new ToolRegistry()
  registerDesktopSessionTools(registry, ports(configDir, archived))
  return json(
    await registry.get('session::search_context')!.handler({ query: 'needle', ...args }, ctx),
  )
}

function hitIds(body: Record<string, unknown>): string[] {
  return (body.hits as Array<{ sessionId: string }>).map((h) => h.sessionId).sort()
}

describe('session::search_context', () => {
  it('finds matches in every transcript by default', async () => {
    const dir = await transcripts(['a', 'b'])
    expect(hitIds(await search(dir, [], {}))).toEqual(['a', 'b'])
  })

  it('hides archived conversations unless they were asked for', async () => {
    const dir = await transcripts(['a', 'b'])
    expect(hitIds(await search(dir, ['b'], {}))).toEqual(['a'])

    const withArchived = await search(dir, ['b'], { includeArchived: true })
    expect(hitIds(withArchived)).toEqual(['a', 'b'])
    // And the flag travels with the hit, so a caller can say which it is.
    const archivedHits = (withArchived.hits as Array<{ archived: boolean }>).filter(
      (h) => h.archived,
    )
    expect(archivedHits).toHaveLength(1)
  })

  it('reports nothing archived when the host has no cache', async () => {
    const dir = await transcripts(['a'])
    const registry = new ToolRegistry()
    const p = ports(dir, [])
    delete p.archivedSessions
    registerDesktopSessionTools(registry, p)
    const body = json(
      await registry.get('session::search_context')!.handler({ query: 'needle' }, ctx),
    )
    expect(hitIds(body)).toEqual(['a'])
  })
})

describe('session::read_compacted', () => {
  it('lists, searches, and reads archived pre-compaction context for the active session', async () => {
    const dir = await transcripts([])
    const meta = await saveCompactionArchive(dir, {
      sessionId: 'sess-cmp-1',
      mode: 'model-summary',
      messages: [
        { role: 'user', content: '必须把超时改成 45 秒' },
        { role: 'assistant', content: '已调整 timeoutMs=45000' },
      ],
      summary: '超时改成了 45 秒',
      keptCount: 2,
      historyBeforeTokens: 100_000,
      historyAfterTokens: 6_000,
      historyReductionPct: 94,
      beforeTokens: 120_000,
      afterTokens: 26_000,
    })

    const registry = new ToolRegistry()
    registerDesktopSessionTools(registry, ports(dir, []))
    const tool = registry.get('session::read_compacted')!
    const sessCtx: ToolContext = { ...ctx, sessionId: 'sess-cmp-1' }

    const listed = json(await tool.handler({ action: 'list' }, sessCtx))
    expect(listed.count).toBe(1)
    expect((listed.archives as Array<{ id: string }>)[0]?.id).toBe(meta.id)

    const searched = json(await tool.handler({ action: 'search', query: '45000' }, sessCtx))
    expect((searched.hits as Array<{ messageIndex: number }>)[0]?.messageIndex).toBe(1)

    const read = json(
      await tool.handler({ action: 'read', archiveId: meta.id, messageIndex: 0 }, sessCtx),
    )
    const msgs = read.messages as Array<{ text: string }>
    expect(msgs).toHaveLength(1)
    expect(msgs[0]?.text).toContain('45 秒')
  })
})
