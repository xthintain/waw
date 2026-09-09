// parseMcpServersEnv 单测：MCP_SERVERS 环境变量（JSON 数组）→ McpServerConfig[]。
// 铁律：纯解析、绝不抛错——非法 JSON/非数组/条目缺字段 → 跳过或 []。
import { describe, expect, it } from 'vitest'
import { parseMcpServersEnv } from '../src/agent/mcp/parse-mcp-servers-env.js'

describe('parseMcpServersEnv', () => {
  it('合法数组：name/command/args/env 完整解析，缺省默认返回 []', () => {
    const env = {
      MCP_SERVERS: JSON.stringify([
        {
          name: 'fs',
          command: 'npx',
          args: ['-y', 'mcp-server-fs'],
          env: { PORT: '7000', EMPTY: '' },
        },
        { name: 'tools', command: 'python', args: ['-m', 'tools'] },
      ]),
    } as NodeJS.ProcessEnv
    expect(parseMcpServersEnv(env)).toEqual([
      {
        name: 'fs',
        command: 'npx',
        args: ['-y', 'mcp-server-fs'],
        env: { PORT: '7000', EMPTY: '' },
      },
      { name: 'tools', command: 'python', args: ['-m', 'tools'] },
    ])
    // 未设置 / 空串 → []
    expect(parseMcpServersEnv({} as NodeJS.ProcessEnv)).toEqual([])
    expect(parseMcpServersEnv({ MCP_SERVERS: '' } as NodeJS.ProcessEnv)).toEqual([])
  })

  it('非法 JSON / 非数组 → 返回 [] 而不抛', () => {
    expect(parseMcpServersEnv({ MCP_SERVERS: '{ not json' } as NodeJS.ProcessEnv)).toEqual([])
    expect(parseMcpServersEnv({ MCP_SERVERS: '{"name":"x"}' } as NodeJS.ProcessEnv)).toEqual([])
    expect(
      parseMcpServersEnv({
        MCP_SERVERS: JSON.stringify({ mcpServers: { a: { command: 'x' } } }),
      } as NodeJS.ProcessEnv),
    ).toEqual([])
  })

  it('条目缺 name/command 或类型不对 → 跳过该条目，其余保留；坏字段不拖拽', () => {
    const env = {
      MCP_SERVERS: JSON.stringify([
        { name: 'ok', command: 'npx' },
        { name: '', command: 'x' },
        { command: 'no-name' },
        { name: 'no-command' },
        'not-an-object',
        { name: 'bad-args', command: 'x', args: ['keep', 42, { a: 1 }] },
        { name: 'bad-env', command: 'x', env: { A: '1', B: 2 } },
      ]),
    } as NodeJS.ProcessEnv
    expect(parseMcpServersEnv(env)).toEqual([
      { name: 'ok', command: 'npx' },
      { name: 'bad-args', command: 'x', args: ['keep'] },
      { name: 'bad-env', command: 'x', env: { A: '1' } },
    ])
  })
})
