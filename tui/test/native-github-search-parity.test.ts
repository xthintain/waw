// Direct Rust contract tests for `github::search`. GitHub is replaced by a
// local HTTP server via GITHUB_API_BASE; tests assert planner lanes, Chinese
// expansion, typo correction, ranking order/scores, rate-limit headers, empty
// results, anonymous warnings, and model-facing projection fields.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CallToolResult } from '../src/agent/types.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-github-search-'))
const configDir = join(root, 'config')
let client: WawTools | null = null
let server: Server
const oldApiBase = process.env.GITHUB_API_BASE
const oldToken = process.env.GITHUB_TOKEN

const repos = [
  {
    full_name: 'acme/mcp-server',
    name: 'mcp-server',
    owner: { login: 'acme' },
    html_url: 'https://github.com/acme/mcp-server',
    description: 'MCP server for databases',
    topics: ['mcp', 'database'],
    stargazers_count: 120,
    forks_count: 12,
    language: 'TypeScript',
    license: { spdx_id: 'MIT' },
    pushed_at: '2026-02-01T00:00:00Z',
    updated_at: '2026-02-01T00:00:00Z',
    default_branch: 'main',
    archived: false,
  },
  {
    full_name: 'acme/db-tools',
    name: 'db-tools',
    owner: { login: 'acme' },
    html_url: 'https://github.com/acme/db-tools',
    description: 'Database utilities for agents',
    topics: ['database'],
    stargazers_count: 32,
    forks_count: 3,
    language: 'Python',
    license: { spdx_id: 'Apache-2.0' },
    pushed_at: '2025-12-01T00:00:00Z',
    updated_at: '2025-12-01T00:00:00Z',
    default_branch: 'master',
    archived: false,
  },
  {
    full_name: 'acme/awesome-mcp',
    name: 'awesome-mcp',
    owner: { login: 'acme' },
    html_url: 'https://github.com/acme/awesome-mcp',
    description: 'MCP servers collection',
    topics: ['mcp'],
    stargazers_count: 999,
    forks_count: 80,
    language: 'Go',
    license: { spdx_id: 'MIT' },
    pushed_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    default_branch: 'main',
    archived: false,
  },
]

interface LaneView {
  id: string
  api: string
  q: string
  count: number
  error?: string
}

interface HitView {
  fullName: string
  kind: string
  secondaryKinds?: string[]
  score: number
  stars: number
  language?: string
  updatedAt?: string
  description: string
  matchReasons: string[]
  installKind: string
  installRef: string
  skillSubdir?: string
  skillPaths?: string[]
  url: string
}

interface SearchView {
  query: string
  kind: string
  authMode: string
  cached: boolean
  elapsedMs: number
  corrections?: Array<{ from: string; to: string }>
  translations?: Array<{ from: string; to: string }>
  lanes: LaneView[]
  rateLimited: boolean
  rateLimit?: { limit: number; remaining: number; resetAt: string }
  warnings?: string[]
  hits: HitView[]
}

function sendJson(res: ServerResponse, value: unknown): void {
  const body = JSON.stringify(value)
  res.writeHead(200, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
    'x-ratelimit-limit': '30',
    'x-ratelimit-remaining': '29',
    'x-ratelimit-reset': '1700000000',
  })
  res.end(body)
}

function defaultHandler(req: IncomingMessage, res: ServerResponse): void {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (url.pathname === '/repos/acme/mcp-server') {
    sendJson(res, repos[0])
    return
  }
  if (url.pathname === '/search/repositories') {
    sendJson(res, { items: repos })
    return
  }
  if (url.pathname === '/search/code') {
    sendJson(res, {
      items: [
        { path: 'package.json', repository: repos[0] },
        { path: 'skills/pdf/SKILL.md', repository: repos[1] },
      ],
    })
    return
  }
  sendJson(res, { message: 'not found' })
}

async function rustCall(query: string, extra: Record<string, unknown> = {}): Promise<SearchView> {
  if (!client) throw new Error('waw-tools binary not built')
  const res: CallToolResult = await client.call(
    'github::search',
    {
      query,
      kind: extra.kind ?? 'mcp',
      ...(extra.language ? { language: extra.language } : {}),
      limit: extra.limit ?? 8,
      includeCode: extra.includeCode !== false,
      __configDir: configDir,
    },
    { workspaceRoot: root, timeoutMs: 60_000 },
  )
  expect(res.isError).not.toBe(true)
  const text = res.content[0]?.type === 'text' ? res.content[0].text : '{}'
  return JSON.parse(text) as SearchView
}

beforeAll(async () => {
  server = createServer(defaultHandler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('server did not bind')
  process.env.GITHUB_API_BASE = `http://127.0.0.1:${address.port}`
  process.env.GITHUB_TOKEN = 'test-token'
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

describe.skipIf(!binary)('github::search contract', () => {
  it('runs mcp lanes and returns sorted projected hits with rate limit info', async () => {
    const query = `database mcp ${randomUUID()}`
    const data = await rustCall(query)

    expect(data.query).toBe(query)
    expect(data.kind).toBe('mcp')
    expect(data.rateLimited).toBe(false)
    expect(data.rateLimit).toMatchObject({ limit: 30, remaining: 29 })
    expect(typeof data.elapsedMs).toBe('number')
    expect(typeof data.cached).toBe('boolean')
    expect(data.lanes.length).toBeGreaterThanOrEqual(2)
    expect(data.lanes.some((lane) => lane.api === 'repos')).toBe(true)
    expect(data.lanes.some((lane) => lane.api === 'code')).toBe(true)

    expect(data.hits.length).toBeGreaterThanOrEqual(1)
    expect(data.hits.length).toBeLessThanOrEqual(8)
    for (let i = 1; i < data.hits.length; i += 1) {
      expect(data.hits[i - 1]!.score).toBeGreaterThanOrEqual(data.hits[i]!.score)
    }

    const top = data.hits.find((hit) => hit.fullName === 'acme/mcp-server')
    expect(top).toBeDefined()
    expect(top).toMatchObject({
      fullName: 'acme/mcp-server',
      kind: 'mcp',
      stars: 120,
      language: 'TypeScript',
      updatedAt: '2026-02-01',
      description: 'MCP server for databases',
      url: 'https://github.com/acme/mcp-server',
    })
    expect(Array.isArray(top!.matchReasons)).toBe(true)
    expect(top!.matchReasons.length).toBeGreaterThan(0)
    expect(typeof top!.installKind).toBe('string')
    expect(typeof top!.installRef).toBe('string')
  })

  it('omits code search lanes when includeCode=false on a skill query', async () => {
    const query = `pdf skill ${randomUUID()}`
    const data = await rustCall(query, { kind: 'skill', includeCode: false })

    expect(data.kind).toBe('skill')
    expect(data.lanes.length).toBeGreaterThan(0)
    expect(data.lanes.every((lane) => lane.api !== 'code')).toBe(true)
    expect(data.hits.every((hit) => hit.description.length <= 220)).toBe(true)
  })

  it('expands Chinese terms via translations on mcp queries', async () => {
    const query = `数据库 mcp ${randomUUID()}`
    const data = await rustCall(query)

    expect(data.translations).toBeDefined()
    expect(data.translations!.some((item) => item.from === '数据库')).toBe(true)
    expect(data.lanes.length).toBeGreaterThan(0)
    expect(data.hits.length).toBeGreaterThan(0)
  })

  it('applies typo correction and fans out across all lanes', async () => {
    const query = `playwrigt ${randomUUID()}`
    const data = await rustCall(query, { kind: 'all' })

    expect(data.kind).toBe('all')
    expect(data.corrections).toBeDefined()
    expect(
      data.corrections!.some((item) => item.from === 'playwrigt' && item.to === 'playwright'),
    ).toBe(true)
    expect(data.lanes.length).toBeGreaterThanOrEqual(2)
  })

  it('supports plugin and project lanes with language filter and limit cap', async () => {
    for (const [kind, query] of [
      ['plugin', `waw plugin ${randomUUID()}`],
      ['project', `database tools ${randomUUID()}`],
    ] as const) {
      const data = await rustCall(query, { kind, language: 'TypeScript', limit: 3 })
      expect(data.kind).toBe(kind)
      expect(data.lanes.length).toBeGreaterThan(0)
      expect(data.lanes.some((lane) => lane.q.includes('language:TypeScript'))).toBe(true)
      expect(data.hits.length).toBeLessThanOrEqual(3)
    }
  })

  it('handles direct repository lookup without multi-lane fanout', async () => {
    const data = await rustCall('acme/mcp-server', { kind: 'mcp' })
    expect(data.hits).toHaveLength(1)
    expect(data.hits[0]).toMatchObject({
      fullName: 'acme/mcp-server',
      stars: 120,
      language: 'TypeScript',
      updatedAt: '2026-02-01',
      url: 'https://github.com/acme/mcp-server',
    })
  })

  it('surfaces rate limiting status, headers and warning on HTTP 403', async () => {
    const query = `rate-limit-${randomUUID()}`
    server.removeAllListeners('request')
    server.on('request', (_req, res) => {
      res.writeHead(403, {
        'content-type': 'application/json',
        'x-ratelimit-limit': '10',
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': '1700000000',
      })
      res.end(JSON.stringify({ message: 'API rate limit exceeded' }))
    })
    try {
      const data = await rustCall(query)
      expect(data.rateLimited).toBe(true)
      expect(data.rateLimit).toMatchObject({ limit: 10, remaining: 0 })
      expect(data.hits).toEqual([])
      expect(data.warnings).toBeDefined()
      expect(data.warnings!.length).toBeGreaterThan(0)
    } finally {
      server.removeAllListeners('request')
      server.on('request', defaultHandler)
    }
  })

  it('reports anonymous authMode and no-token warning on empty results', async () => {
    process.env.GITHUB_TOKEN = ''
    client?.close()
    client = binary ? new WawTools(binary) : null
    const query = `nothing-here-${randomUUID()}`
    server.removeAllListeners('request')
    server.on('request', (_req, res) => {
      const body = JSON.stringify({ items: [] })
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
      })
      res.end(body)
    })
    try {
      const data = await rustCall(query, { kind: 'skill' })
      expect(data.authMode).toBe('anonymous')
      expect(data.hits).toEqual([])
      expect(data.warnings).toBeDefined()
      expect(data.warnings!.some((w) => /token|匿名|限额|GITHUB_TOKEN/i.test(w))).toBe(true)
    } finally {
      server.removeAllListeners('request')
      server.on('request', defaultHandler)
      process.env.GITHUB_TOKEN = 'test-token'
    }
  })
})
