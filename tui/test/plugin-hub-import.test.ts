import { describe, expect, it } from 'vitest'
import { parseClaudeMcpConfig } from '../src/agent/plugin-hub/import/parse-claude-mcp.js'
import { parseCodexMcpConfig } from '../src/agent/plugin-hub/import/parse-codex-mcp.js'
import { parsePluginImportContent } from '../src/agent/plugin-hub/import/parse-plugin-import.js'
import { expandEnvTemplates } from '../src/agent/plugin-hub/import/expand-env.js'

describe('import 层', () => {
  it('expandEnvTemplates：${VAR} 替换 + 缺省空串', () => {
    expect(expandEnvTemplates('${HOME}/x', { HOME: '/home/u' })).toBe('/home/u/x')
    expect(expandEnvTemplates('a${NOPE}b', {})).toBe('ab')
  })

  it('parseClaudeMcpConfig：.mcp.json 形态 → candidates（含 command/args/env，env 展开）', () => {
    const json = JSON.stringify({
      mcpServers: {
        fs: {
          command: 'npx',
          args: ['@modelcontextprotocol/server-filesystem', '${PWD}'],
          env: { API: '${KEY}' },
        },
      },
    })
    const ret = parseClaudeMcpConfig(json, { PWD: '/ws', KEY: 'k1' } as NodeJS.ProcessEnv)
    expect(ret).not.toBeNull()
    expect(ret![0]).toMatchObject({
      name: 'fs',
      command: 'npx',
      args: ['@modelcontextprotocol/server-filesystem', '/ws'],
      env: { API: 'k1' },
    })
  })

  it('parseCodexMcpConfig：TOML 形态；非法 TOML 返回 null', () => {
    const toml = `[mcp_servers.tools]\ncommand = "python"\nargs = ["-m", "mcp_server"]\n`
    const ret = parseCodexMcpConfig(toml, {})
    expect(ret![0]).toMatchObject({ name: 'tools', command: 'python', args: ['-m', 'mcp_server'] })
    expect(parseCodexMcpConfig('not = toml [', {})).toBeNull()
  })

  it('parsePluginImportContent：source 分派返回 candidates；非法内容 throw', () => {
    const claude = parsePluginImportContent(
      JSON.stringify({ mcpServers: { a: { command: 'x' } } }),
      'claude',
      {},
    )
    expect(claude.detectedSource).toBe('claude')
    expect(claude.candidates).toHaveLength(1)
    expect(() => parsePluginImportContent('{ broken', 'claude', {})).toThrow()
  })
})
