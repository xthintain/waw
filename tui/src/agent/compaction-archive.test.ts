import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { LlmMessage } from '@waw/llm-compat'
import {
  formatArchivePromptNotice,
  listCompactionArchives,
  MAX_ARCHIVES_PER_SESSION,
  READ_COMPACTED_TOOL_NAME,
  readCompactionArchive,
  saveCompactionArchive,
  searchCompactionArchives,
} from './compaction-archive.js'

const dirs: string[] = []
async function makeDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'waw-cmp-archive-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('compaction-archive', () => {
  it('saves, lists, searches, and reads pre-compaction messages with bounded budgets', async () => {
    const dir = await makeDir()
    const messages: LlmMessage[] = [
      { role: 'user', content: '必须把端口改成 19443 并且保留 mTLS 校验' },
      {
        role: 'assistant',
        content: '我先检查 pki.mjs',
        tool_calls: [
          {
            id: 'call-1',
            function: { name: 'fs::read_file', arguments: '{"path":"lib/pki.mjs"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call-1', content: `SSL_VERIFY_ERROR_${'x'.repeat(8000)}_END` },
      { role: 'assistant', content: '已定位到 SAN 字段缺失问题' },
    ]

    const meta = await saveCompactionArchive(dir, {
      sessionId: 'sess-alpha',
      mode: 'model-summary',
      messages,
      summary: '修复了端口 19443 与 SAN 字段问题',
      keptCount: 4,
      historyBeforeTokens: 380_000,
      historyAfterTokens: 28_000,
      historyReductionPct: 93,
      beforeTokens: 406_000,
      afterTokens: 54_000,
    })

    expect(meta.id).toMatch(/^cmp-/)
    expect(meta.droppedCount).toBe(4)
    expect(meta.historyReductionPct).toBe(93)

    const list = await listCompactionArchives(dir, 'sess-alpha')
    expect(list).toHaveLength(1)
    expect(list[0]?.id).toBe(meta.id)

    const found = await searchCompactionArchives(dir, 'sess-alpha', {
      query: '19443 mTLS',
      matchMode: 'all',
    })
    expect(found.hits).toHaveLength(1)
    expect(found.hits[0]?.messageIndex).toBe(0)
    expect(found.hits[0]?.excerpt).toContain('19443')

    const readSingle = await readCompactionArchive(dir, 'sess-alpha', {
      archiveId: meta.id,
      messageIndex: 2,
      maxCharsPerMessage: 600,
    })
    expect(readSingle?.messages).toHaveLength(1)
    expect(readSingle?.messages[0]?.truncated).toBe(true)
    expect(readSingle?.messages[0]?.text).toContain('SSL_VERIFY_ERROR_')
    expect(readSingle?.messages[0]?.text).toContain('_END')
    expect(readSingle?.messages[0]?.text.length).toBeLessThanOrEqual(660)

    const notice = formatArchivePromptNotice(meta.id, 4)
    expect(notice).toContain(meta.id)
    expect(notice).toContain(READ_COMPACTED_TOOL_NAME)
  })

  it('prunes oldest archives when exceeding MAX_ARCHIVES_PER_SESSION', async () => {
    const dir = await makeDir()
    for (let i = 0; i < MAX_ARCHIVES_PER_SESSION + 4; i += 1) {
      await saveCompactionArchive(dir, {
        sessionId: 'sess-prune',
        mode: 'extractive',
        messages: [{ role: 'user', content: `turn ${i}` }],
        summary: `summary ${i}`,
        keptCount: 1,
        historyBeforeTokens: 1000,
        historyAfterTokens: 80,
        historyReductionPct: 92,
        beforeTokens: 1200,
        afterTokens: 280,
      })
    }
    const list = await listCompactionArchives(dir, 'sess-prune')
    expect(list.length).toBe(MAX_ARCHIVES_PER_SESSION)
  })
})
