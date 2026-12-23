// Direct Rust contract tests for `github::inspect`. GitHub itself is replaced
// by a local HTTP server through GITHUB_API_BASE; tests assert metadata, tree
// inspection, README sanitization/truncation, MCP hints, subdir selection,
// error handling, URL parsing, and host configDir token loading.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CallToolResult } from '../src/agent/types.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-github-inspect-'))
const configDir = join(root, 'config')
let client: WawTools | null = null
let server: Server
let lastAuthHeader: string | undefined
const oldApiBase = process.env.GITHUB_API_BASE
const oldToken = process.env.GITHUB_TOKEN

const readme = [
  '# Acme skills',
  '[![build](https://img.shields.io/badge/x)](https://example.com)',
  '<p align="center"><img src="hero.png"></p>',
  'Install `npx -y @acme/mcp-server` or `uvx acme-tool`.',
  'Another MCP: npx -y @acme/other-server.',
  '',
  '```bash',
  'npx -y @acme/mcp-server',
  '```',
].join('\n')

const packageJson = JSON.stringify({
  name: '@acme/mcp-package',
  bin: { mcp: 'dist/index.js' },
  dependencies: { '@modelcontextprotocol/sdk': '^1.0.0' },
})

const meta = {
  full_name: 'acme/skills',
  name: 'skills',
  owner: { login: 'acme' },
  html_url: 'https://github.com/acme/skills',
  description: 'Agent skills for Claude and WAW',
  topics: ['agent-skills', 'mcp'],
  stargazers_count: 42,
  forks_count: 5,
  language: 'TypeScript',
  license: { spdx_id: 'MIT' },
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-02-01T00:00:00Z',
  default_branch: 'main',
  archived: false,
}

const tree = [
  { path: 'skills/pdf/SKILL.md', type: 'blob' },
  { path: 'skills/docx/SKILL.md', type: 'blob' },
  { path: 'plugin.json', type: 'blob' },
  { path: 'package.json', type: 'blob' },
  { path: 'README.md', type: 'blob' },
  { path: 'src/index.ts', type: 'blob' },
  { path: 'skills/pdf/references/guide.md', type: 'blob' },
  { path: 'skills', type: 'tree' },
]

function b64(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64')
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function defaultHandler(req: IncomingMessage, res: ServerResponse): void {
  lastAuthHeader = req.headers.authorization
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (url.pathname === '/repos/acme/skills') {
    sendJson(res, 200, meta)
    return
  }
  if (url.pathname === '/repos/acme/skills/git/trees/main') {
    sendJson(res, 200, { tree })
    return
  }
  if (url.pathname === '/repos/acme/skills/contents/README.md') {
    sendJson(res, 200, { content: b64(readme), encoding: 'base64' })
    return
  }
  if (url.pathname === '/repos/acme/skills/contents/package.json') {
    sendJson(res, 200, { content: b64(packageJson), encoding: 'base64' })
    return
  }
  if (url.pathname === '/repos/acme/skills/contents/readme.md') {
    sendJson(res, 404, { message: 'Not Found' })
    return
  }
  if (url.pathname === '/repos/acme/missing') {
    sendJson(res, 404, { message: 'Not Found' })
    return
  }
  if (url.pathname === '/repos/acme/boom') {
    sendJson(res, 500, { message: 'boom' })
    return
  }
  sendJson(res, 404, { message: 'Not Found' })
}

beforeAll(async () => {
  server = createServer(defaultHandler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('server did not bind')
  process.env.GITHUB_API_BASE = `http://127.0.0.1:${address.port}`
  process.env.GITHUB_TOKEN = 'test-token'
  mkdirSync(configDir, { recursive: true })
  client = binary ? new WawTools(binary) : null
})

afterAll(async () => {
  client?.close()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  if (oldApiBase == null) delete process.env.GITHUB_API_BASE
  else process.env.GITHUB_API_BASE = oldApiBase
  if (oldToken == null) delete process.env.GITHUB_TOKEN
  else process.env.GITHUB_TOKEN = oldToken
  rmSync(root, { recursive: true, force: true })
})

async function rustCall(args: Record<string, unknown>): Promise<CallToolResult> {
  if (!client) throw new Error('waw-tools binary not built')
  return client.call(
    'github::inspect',
    { ...args, __configDir: configDir },
    { workspaceRoot: root, timeoutMs: 30_000 },
  )
}

function textOf(result: CallToolResult): string {
  return result.content[0]?.type === 'text' ? result.content[0].text : ''
}

function jsonOf(result: CallToolResult): Record<string, unknown> {
  return JSON.parse(textOf(result)) as Record<string, unknown>
}

describe.skipIf(!binary)('github::inspect contract', () => {
  it('returns metadata, tree, cleaned README, MCP hints and install suggestions', async () => {
    const res = await rustCall({ repo: 'acme/skills' })
    expect(res.isError).not.toBe(true)
    const detail = jsonOf(res)

    expect(detail).toMatchObject({
      fullName: 'acme/skills',
      url: 'https://github.com/acme/skills',
      description: 'Agent skills for Claude and WAW',
      topics: ['agent-skills', 'mcp'],
      stars: 42,
      forks: 5,
      language: 'TypeScript',
      license: 'MIT',
      defaultBranch: 'main',
      kind: 'skill',
      skillPaths: ['skills/pdf/SKILL.md', 'skills/docx/SKILL.md'],
      pluginFiles: ['plugin.json'],
      readmeTruncated: false,
    })

    const rootFiles = detail.rootFiles as string[]
    expect(rootFiles).toContain('package.json')
    expect(rootFiles).toContain('plugin.json')
    expect(rootFiles).toContain('README.md')

    const excerpt = String(detail.readmeExcerpt ?? '')
    expect(excerpt).toContain('# Acme skills')
    expect(excerpt).toContain('npx -y @acme/mcp-server')
    expect(excerpt).not.toContain('img.shields.io')
    expect(excerpt).not.toContain('<img')
    expect(excerpt).not.toContain('hero.png')

    const mcpConfigs = (detail.mcpConfigs ?? []) as Array<Record<string, unknown>>
    expect(mcpConfigs.some((c) => c.packageName === '@acme/mcp-package')).toBe(true)
    expect(
      mcpConfigs.some((c) => c.command === 'npx' && c.packageName === '@acme/mcp-server'),
    ).toBe(true)
    expect(mcpConfigs.some((c) => c.command === 'uvx' && c.packageName === 'acme-tool')).toBe(true)

    const suggestions = (detail.installSuggestions ?? []) as Array<Record<string, unknown>>
    expect(suggestions.some((s) => s.kind === 'skill')).toBe(true)
    expect(suggestions.some((s) => s.kind === 'mcp-stdio')).toBe(true)
    expect(suggestions.some((s) => s.kind === 'plugin')).toBe(true)
  })

  it('handles subdir selection and includeReadme=false', async () => {
    const subdirRes = await rustCall({ repo: 'acme/skills', subdir: 'skills/docx' })
    expect(subdirRes.isError).not.toBe(true)
    const subdirDetail = jsonOf(subdirRes)
    expect(subdirDetail.fullName).toBe('acme/skills')
    const skillPaths = subdirDetail.skillPaths as string[]
    expect(skillPaths).toContain('skills/docx/SKILL.md')

    const subdirSuggestions = (subdirDetail.installSuggestions ?? []) as Array<
      Record<string, unknown>
    >
    expect(subdirSuggestions.some((s) => s.kind === 'skill' && s.subdir === 'skills/docx')).toBe(
      true,
    )

    const noReadmeRes = await rustCall({ repo: 'acme/skills', includeReadme: false })
    expect(noReadmeRes.isError).not.toBe(true)
    const noReadmeDetail = jsonOf(noReadmeRes)
    expect(noReadmeDetail.readmeExcerpt).toBe('')
    expect(noReadmeDetail.readmeTruncated).toBe(false)
  })

  it('parses GitHub URLs and fails cleanly on 404, 500, invalid repo and missing arg', async () => {
    const fromUrl = await rustCall({ repo: 'https://github.com/acme/skills/tree/main' })
    expect(fromUrl.isError).not.toBe(true)
    expect(jsonOf(fromUrl).fullName).toBe('acme/skills')

    const missing = await rustCall({ repo: 'acme/missing' })
    expect(missing.isError).toBe(true)
    expect(textOf(missing)).toBe('仓库不存在或无权限访问：acme/missing')

    const boom = await rustCall({ repo: 'acme/boom' })
    expect(boom.isError).toBe(true)
    expect(textOf(boom)).toMatch(/500|boom/i)

    const invalid = await rustCall({ repo: 'not-a-repo' })
    expect(invalid.isError).toBe(true)
    expect(textOf(invalid).length).toBeGreaterThan(0)

    const empty = await rustCall({})
    expect(empty.isError).toBe(true)
    expect(textOf(empty)).toBe('repo is required')
  })

  it('truncates oversized READMEs and marks readmeTruncated=true', async () => {
    const long = `${readme}\n\n${'line of readme\n'.repeat(400)}`
    server.removeAllListeners('request')
    server.on('request', (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname === '/repos/acme/skills/contents/README.md') {
        sendJson(res, 200, { content: b64(long), encoding: 'base64' })
        return
      }
      defaultHandler(req, res)
    })
    try {
      const res = await rustCall({ repo: 'acme/skills' })
      expect(res.isError).not.toBe(true)
      const detail = jsonOf(res)
      expect(detail.readmeTruncated).toBe(true)
      const excerpt = String(detail.readmeExcerpt ?? '')
      expect(excerpt.length).toBeGreaterThan(0)
      expect(excerpt.length).toBeLessThan(long.length)
    } finally {
      server.removeAllListeners('request')
      server.on('request', defaultHandler)
    }
  })

  it('reads a token from the host configDir when GITHUB_TOKEN is unset', async () => {
    process.env.GITHUB_TOKEN = ''
    client?.close()
    client = binary ? new WawTools(binary) : null
    writeFileSync(join(configDir, 'github.json'), JSON.stringify({ token: 'file-token' }), 'utf8')
    lastAuthHeader = undefined
    try {
      const res = await rustCall({ repo: 'acme/skills' })
      expect(res.isError).not.toBe(true)
      expect(jsonOf(res).fullName).toBe('acme/skills')
      expect(lastAuthHeader).toBe('Bearer file-token')
    } finally {
      process.env.GITHUB_TOKEN = 'test-token'
      client?.close()
      client = binary ? new WawTools(binary) : null
    }
  })
})
