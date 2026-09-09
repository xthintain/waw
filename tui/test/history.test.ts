// 会话历史测试：JSONL 往返 / 标题推导 / 会话列表 / resume 块快照（含中断收尾与 nudge 过滤）。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { LlmMessage } from '../src/agent/llm.js'
import {
  blocksFromLlmMessages,
  listSessions,
  loadSession,
  newSessionMeta,
  saveSession,
  sessionFile,
  titleFromMessages,
} from '../src/local/history.js'

const tmpRoot = mkdtempSync(path.join(tmpdir(), 'waw-tui-history-'))
afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true })
})

const sessionsDir = path.join(tmpRoot, 'sessions')

describe('JSONL 存取往返', () => {
  it('saveSession → loadSession：meta（含标题推导）与 messages 完整', () => {
    const meta = newSessionMeta('D:/ws')
    const messages: LlmMessage[] = [
      { role: 'user', content: '帮我看看这个项目' },
      {
        role: 'assistant',
        content: '好的',
        tool_calls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'shell::exec', arguments: '{"command":"ls"}' },
          },
        ],
      },
      {
        role: 'tool',
        tool_call_id: 'c1',
        content: JSON.stringify({ content: [{ type: 'text', text: 'a.txt' }] }),
      },
    ]
    const saved = saveSession(sessionsDir, meta.id, messages, { workspaceRoot: 'D:/ws' })
    expect(saved.title).toBe('帮我看看这个项目')
    expect(saved.messageCount).toBe(3)
    const loaded = loadSession(sessionsDir, meta.id)
    expect(loaded).not.toBeNull()
    expect(loaded!.meta.id).toBe(meta.id)
    expect(loaded!.meta.workspaceRoot).toBe('D:/ws')
    expect(loaded!.messages).toHaveLength(3)
    expect(loaded!.messages[0]).toEqual({ role: 'user', content: '帮我看看这个项目' })
  })

  it('再次保存刷新 updatedAt，显式 title 优先于推导', () => {
    const meta = newSessionMeta('D:/ws')
    saveSession(sessionsDir, meta.id, [{ role: 'user', content: 'x' }])
    const again = saveSession(sessionsDir, meta.id, [{ role: 'user', content: 'x' }], {
      title: '定制标题',
    })
    expect(again.title).toBe('定制标题')
    expect(loadSession(sessionsDir, meta.id)!.meta.title).toBe('定制标题')
  })

  it('文件缺失 / header 损坏 / 非法消息行 → null 或过滤', () => {
    expect(loadSession(sessionsDir, 'not-exist')).toBeNull()
    const badId = 'bad-header'
    writeFileSync(sessionFile(sessionsDir, badId), 'not-json\n', 'utf8')
    expect(loadSession(sessionsDir, badId)).toBeNull()
  })
})

describe('titleFromMessages', () => {
  it('首条 user 文本前 40 字符；空白折叠', () => {
    expect(titleFromMessages([{ role: 'user', content: '  hello   world ' }])).toBe('hello world')
  })

  it('超长截断加省略号；无 user 回退空会话', () => {
    expect(titleFromMessages([{ role: 'user', content: 'a'.repeat(50) }])).toBe(
      `${'a'.repeat(40)}…`,
    )
    expect(titleFromMessages([{ role: 'assistant', content: 'x' }])).toBe('(empty session)')
  })
})

describe('listSessions', () => {
  it('按 updatedAt 降序；损坏文件跳过', async () => {
    const a = newSessionMeta('D:/ws')
    saveSession(sessionsDir, a.id, [{ role: 'user', content: '早' }])
    // 两次保存跨毫秒，保证 updatedAt 严格递增（同毫秒时排序不稳定）
    await new Promise((resolve) => setTimeout(resolve, 3))
    const b = newSessionMeta('D:/ws')
    saveSession(sessionsDir, b.id, [{ role: 'user', content: '晚' }])
    const metas = listSessions(sessionsDir)
    expect(metas.map((m) => m.id)).toContain(a.id)
    expect(metas.map((m) => m.id)).toContain(b.id)
    expect(metas.findIndex((m) => m.id === b.id)).toBeLessThan(
      metas.findIndex((m) => m.id === a.id),
    )
    const badId = 'broken'
    writeFileSync(sessionFile(sessionsDir, badId), 'not-json\n', 'utf8')
    expect(listSessions(sessionsDir).map((m) => m.id)).not.toContain(badId)
  })

  it('目录不存在返回空数组', () => {
    expect(listSessions(path.join(tmpRoot, 'nope'))).toEqual([])
  })
})

describe('blocksFromLlmMessages（resume 快照）', () => {
  it('user/agent 文本 → 块；tool_calls + tool 结果封口为 ok 工具块', () => {
    const messages: LlmMessage[] = [
      { role: 'user', content: '跑一下测试' },
      {
        role: 'assistant',
        content: '正在执行',
        tool_calls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'shell::exec', arguments: '{"command":"pnpm -v"}' },
          },
        ],
      },
      {
        role: 'tool',
        tool_call_id: 'c1',
        content: JSON.stringify({ content: [{ type: 'text', text: '7.5.0' }] }),
      },
    ]
    const blocks = blocksFromLlmMessages(messages)
    expect(blocks.map((b) => b.kind)).toEqual(['user', 'agent', 'tool'])
    const tool = blocks[2]
    expect(tool).toMatchObject({
      kind: 'tool',
      tool: 'shell::exec',
      status: 'ok',
      summary: 'pnpm -v',
      output: '7.5.0',
    })
  })

  it('tool 结果带 isError → error 工具块', () => {
    const messages: LlmMessage[] = [
      {
        role: 'assistant',
        tool_calls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'fs::read_file', arguments: '{"path":"x"}' },
          },
        ],
      },
      {
        role: 'tool',
        tool_call_id: 'c1',
        content: JSON.stringify({ content: [{ type: 'text', text: 'boom' }], isError: true }),
      },
    ]
    const blocks = blocksFromLlmMessages(messages)
    expect(blocks[0]).toMatchObject({ kind: 'tool', status: 'error', output: 'boom' })
  })

  it('未收结果的工具块（中断遗留）按 error 收口', () => {
    const messages: LlmMessage[] = [
      {
        role: 'assistant',
        tool_calls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'shell::exec', arguments: '{"command":"ping x"}' },
          },
        ],
      },
    ]
    const blocks = blocksFromLlmMessages(messages)
    expect(blocks[0]).toMatchObject({
      kind: 'tool',
      status: 'error',
      output: '(interrupted while running)',
    })
  })

  it('系统注入（nudge/排队提示）不回显', () => {
    const messages: LlmMessage[] = [
      { role: 'user', content: '<waw:protocol>turn_end</waw:protocol>' },
      { role: 'user', content: '（系统提示）以下是排队的请求…' },
      { role: 'user', content: '真实消息' },
    ]
    const blocks = blocksFromLlmMessages(messages)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({ kind: 'user', text: '真实消息' })
  })

  it('连续工具块之间加分割线标记', () => {
    const messages: LlmMessage[] = [
      {
        role: 'assistant',
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'shell::exec', arguments: '{}' } },
          { id: 'c2', type: 'function', function: { name: 'shell::exec', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'r1' },
      { role: 'tool', tool_call_id: 'c2', content: 'r2' },
    ]
    const blocks = blocksFromLlmMessages(messages)
    expect(blocks).toHaveLength(2)
    expect((blocks[1] as { separatorBefore?: boolean }).separatorBefore).toBe(true)
  })

  it('有 catalog：工具块填充 pluginId/pluginName（与 toolBlockFromRun 同源）', () => {
    const messages: LlmMessage[] = [
      {
        role: 'assistant',
        tool_calls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'fs::read_file', arguments: '{"path":"x"}' },
          },
        ],
      },
      {
        role: 'tool',
        tool_call_id: 'c1',
        content: JSON.stringify({ content: [{ type: 'text', text: 'ok' }] }),
      },
    ]
    const catalog = {
      'fs::read_file': {
        name: 'fs::read_file',
        description: 'Read',
        inputSchema: { type: 'object' as const, properties: {} },
        source: 'mcp' as const,
        pluginId: 'p1',
        pluginName: 'filesystem',
      },
    }
    const blocks = blocksFromLlmMessages(messages, catalog)
    expect(blocks[0]).toMatchObject({
      kind: 'tool',
      pluginId: 'p1',
      pluginName: 'filesystem',
    })
    // 无 catalog：源字段 undefined
    const bare = blocksFromLlmMessages(messages)
    const t = bare[0] as { pluginId?: string; pluginName?: string }
    expect(t.pluginId).toBeUndefined()
    expect(t.pluginName).toBeUndefined()
  })
})
