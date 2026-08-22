// plugin-import 单元：Claude JSON / Codex TOML / env 展开 / HTTP skip。
import { describe, expect, it } from 'vitest'
import { expandEnvTemplates } from '../src/business/plugin-hub/import/expand-env'
import { parsePluginImportContent } from '../src/business/plugin-hub/import/parse-plugin-import'

describe('expandEnvTemplates', () => {
  it('展开 ${VAR} 与 ${VAR:-default}', () => {
    const env = { FOO: 'bar' } as NodeJS.ProcessEnv
    expect(expandEnvTemplates('x-${FOO}-y', env)).toBe('x-bar-y')
    expect(expandEnvTemplates('${MISSING:-fallback}', env)).toBe('fallback')
    expect(expandEnvTemplates('${MISSING}', env)).toBe('${MISSING}')
  })
})

describe('parsePluginImportContent', () => {
  it('Claude mcpServers stdio + HTTP skip', () => {
    const r = parsePluginImportContent(
      JSON.stringify({
        mcpServers: {
          mem: {
            type: 'stdio',
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-memory'],
            env: { TOKEN: '${TOKEN:-dev}' },
          },
          docs: { type: 'http', url: 'https://example.com/mcp' },
        },
      }),
      'claude',
      { TOKEN: '' } as NodeJS.ProcessEnv,
    )
    expect(r.detectedSource).toBe('claude')
    expect(r.candidates).toHaveLength(2)
    const ok = r.candidates.find((c) => c.ok && c.name === 'mem')
    expect(ok?.ok).toBe(true)
    if (ok?.ok) {
      expect(ok.request.config).toMatchObject({
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-memory'],
        env: { TOKEN: 'dev' },
        installSource: 'manual',
      })
    }
    const skip = r.candidates.find((c) => !c.ok && c.name === 'docs')
    expect(skip?.ok).toBe(false)
    if (skip && !skip.ok) expect(skip.reason).toMatch(/unsupported transport/)
  })

  it('Codex [mcp_servers] TOML', () => {
    const toml = `
[mcp_servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]
enabled = true

[mcp_servers.context7.env]
MY_KEY = "v1"

[mcp_servers.remote]
url = "https://example.com/mcp"
`
    const r = parsePluginImportContent(toml, 'codex')
    expect(r.detectedSource).toBe('codex')
    const ok = r.candidates.find((c) => c.ok && c.name === 'context7')
    expect(ok?.ok).toBe(true)
    if (ok?.ok) {
      expect(ok.request.name).toBe('context7')
      expect(ok.request.config).toMatchObject({
        command: 'npx',
        args: ['-y', '@upstash/context7-mcp'],
        env: { MY_KEY: 'v1' },
      })
    }
    const skip = r.candidates.find((c) => !c.ok && c.name === 'remote')
    expect(skip && !skip.ok && skip.reason).toMatch(/unsupported transport/)
  })

  it('auto 识别 Claude JSON', () => {
    const r = parsePluginImportContent(
      `{"mcpServers":{"a":{"command":"misc::echo","args":["hi"]}}}`,
    )
    expect(r.detectedSource).toBe('claude')
    expect(r.candidates[0]?.ok).toBe(true)
  })

  it('auto 识别 Codex TOML', () => {
    const r = parsePluginImportContent(`[mcp_servers.x]\ncommand = "true"\n`)
    expect(r.detectedSource).toBe('codex')
    expect(r.candidates[0]?.ok).toBe(true)
  })

  it('enabled=false 跳过', () => {
    const r = parsePluginImportContent(
      `[mcp_servers.off]\nenabled = false\ncommand = "true"\n`,
      'codex',
    )
    expect(r.candidates[0]).toMatchObject({ ok: false, name: 'off' })
  })
})
