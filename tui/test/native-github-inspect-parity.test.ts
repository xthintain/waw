// Cross-language parity for `github::inspect`. GitHub itself is replaced by a
// local HTTP server through GITHUB_API_BASE; both sides use the same token,
// metadata, tree and contents responses.
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CallToolResult } from '../src/agent/types.js'
import { inspectGithubRepo } from '../src/github-discover/repo-inspector.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'
import { jsonResult, textResult } from '../src/agent/tools/_result.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-github-inspect-'))
const configDir = join(root, 'config')
let client: WawTools | null = null
let server: Server
let base = ''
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

function sendJson(res: import('node:http').ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': ByteLength(body) })
  res.end(body)
}

function ByteLength(value: string): number {
  return Buffer.byteLength(value)
}

beforeAll(async () => {
  server = createServer((req, res) => {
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
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('server did not bind')
  base = `http://127.0.0.1:${address.port}`
  process.env.GITHUB_API_BASE = base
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

async function tsCall(args: Record<string, unknown>): Promise<CallToolResult> {
  if (!String(args.repo ?? '').trim()) return textResult('repo is required', true)
  try {
    const detail = await inspectGithubRepo({
      repo: String(args.repo ?? ''),
      subdir: typeof args.subdir === 'string' ? args.subdir : undefined,
      includeReadme: args.includeReadme !== false,
      configDir,
    })
    return jsonResult(detail)
  } catch (error) {
    return textResult(error instanceof Error ? error.message : String(error), true)
  }
}

async function rustCall(args: Record<string, unknown>): Promise<CallToolResult> {
  if (!client) throw new Error('waw-tools binary not built')
  return client.call(
    'github::inspect',
    { ...args, __configDir: configDir },
    { workspaceRoot: root, timeoutMs: 30_000 },
  )
}

async function expectParity(args: Record<string, unknown>): Promise<void> {
  const [ts, rust] = await Promise.all([tsCall(args), rustCall(args)])
  expect(rust).toEqual(ts)
}

describe.skipIf(!binary)('github::inspect parity', () => {
  it('matches metadata, tree, README, MCP hints and suggestions', async () => {
    await expectParity({ repo: 'acme/skills' })
  })

  it('matches subdir selection and includeReadme=false', async () => {
    await expectParity({ repo: 'acme/skills', subdir: 'skills/docx' })
    await expectParity({ repo: 'acme/skills', includeReadme: false })
  })

  it('matches URL input, 404 and metadata failures', async () => {
    await expectParity({ repo: 'https://github.com/acme/skills/tree/main' })
    await expectParity({ repo: 'acme/missing' })
    await expectParity({ repo: 'acme/boom' })
    await expectParity({ repo: 'not-a-repo' })
    await expectParity({})
  })

  it('matches a truncated README', async () => {
    const long = `${readme}\n\n${'line of readme\n'.repeat(400)}`
    const original = server.listeners('request')[0] as (
      req: import('node:http').IncomingMessage,
      res: import('node:http').ServerResponse,
    ) => void
    server.removeAllListeners('request')
    server.on('request', (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname === '/repos/acme/skills/contents/README.md') {
        sendJson(res, 200, { content: b64(long), encoding: 'base64' })
        return
      }
      original(req, res)
    })
    await expectParity({ repo: 'acme/skills' })
    server.removeAllListeners('request')
    server.on('request', original)
  })

  it('reads a token from the host configDir', async () => {
    process.env.GITHUB_TOKEN = ''
    writeFileSync(join(configDir, 'github.json'), JSON.stringify({ token: 'file-token' }), 'utf8')
    await expectParity({ repo: 'acme/skills' })
    process.env.GITHUB_TOKEN = 'test-token'
  })
})
