// Cross-language parity for `github::search`. The planner, ranker, lanes and
// projection must all match; GitHub is replaced by a local HTTP server via
// GITHUB_API_BASE. Timing and cache flags are excluded from the comparison.
import { createServer, type Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CallToolResult } from '../src/agent/types.js'
import { searchGithubDiscover } from '../src/github-discover/github-client.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'
import { jsonResult, textResult } from '../src/agent/tools/_result.js'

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

function sendJson(res: import('node:http').ServerResponse, value: unknown): void {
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

function tsProjection(result: Awaited<ReturnType<typeof searchGithubDiscover>>): CallToolResult {
  return jsonResult({
    query: result.query,
    kind: result.kind,
    authMode: result.authMode,
    cached: result.cached,
    elapsedMs: result.elapsedMs,
    ...(result.corrections.length > 0 ? { corrections: result.corrections } : {}),
    ...(result.translations.length > 0 ? { translations: result.translations } : {}),
    lanes: result.lanesRun.map((lane) => ({
      id: lane.id,
      api: lane.api,
      q: lane.q,
      count: lane.count,
      ...(lane.error ? { error: lane.error } : {}),
    })),
    rateLimited: result.rateLimited,
    ...(result.rateLimit ? { rateLimit: result.rateLimit } : {}),
    ...(result.warnings.length > 0 ? { warnings: result.warnings } : {}),
    hits: result.hits.map((hit) => ({
      fullName: hit.fullName,
      kind: hit.kind,
      ...(hit.secondaryKinds.length > 0 ? { secondaryKinds: hit.secondaryKinds } : {}),
      score: hit.score,
      stars: hit.stars,
      language: hit.language || undefined,
      updatedAt: hit.updatedAt ? hit.updatedAt.slice(0, 10) : undefined,
      description: hit.description.slice(0, 220),
      matchReasons: hit.matchReasons,
      installKind: hit.installKind,
      installRef: hit.installRef,
      ...(hit.skillSubdir ? { skillSubdir: hit.skillSubdir } : {}),
      ...(hit.signals.skillPaths.length > 0 ? { skillPaths: hit.signals.skillPaths } : {}),
      url: hit.url,
    })),
  })
}

async function tsCall(query: string, extra: Record<string, unknown> = {}): Promise<CallToolResult> {
  try {
    const result = await searchGithubDiscover({
      query,
      kind: (extra.kind ?? 'mcp') as 'all' | 'skill' | 'mcp' | 'plugin' | 'project',
      language: typeof extra.language === 'string' ? extra.language : undefined,
      limit: typeof extra.limit === 'number' ? extra.limit : 8,
      includeCode: extra.includeCode !== false,
      configDir,
    })
    return tsProjection(result)
  } catch (error) {
    return textResult(error instanceof Error ? error.message : String(error), true)
  }
}

async function rustCall(
  query: string,
  extra: Record<string, unknown> = {},
): Promise<CallToolResult> {
  if (!client) throw new Error('waw-tools binary not built')
  return client.call(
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
}

function normalize(result: CallToolResult): unknown {
  const parsed = JSON.parse(result.content[0]?.type === 'text' ? result.content[0].text : '{}')
  delete parsed.elapsedMs
  delete parsed.cached
  return parsed
}

beforeAll(async () => {
  server = createServer((req, res) => {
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
  })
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

describe.skipIf(!binary)('github::search parity', () => {
  it('matches the mcp lanes and projected hits', async () => {
    const query = `database mcp ${randomUUID()}`
    const [ts, rust] = await Promise.all([tsCall(query), rustCall(query)])
    expect(normalize(rust)).toEqual(normalize(ts))
  })

  it('matches a skill query without code search', async () => {
    const query = `pdf skill ${randomUUID()}`
    const [ts, rust] = await Promise.all([
      tsCall(query, { kind: 'skill', includeCode: false }),
      rustCall(query, { kind: 'skill', includeCode: false }),
    ])
    expect(normalize(rust)).toEqual(normalize(ts))
  })

  it('matches an mcp query with Chinese expansion', async () => {
    const query = `数据库 mcp ${randomUUID()}`
    const [ts, rust] = await Promise.all([tsCall(query), rustCall(query)])
    expect(normalize(rust)).toEqual(normalize(ts))
  })

  it('matches typo correction and the all lanes', async () => {
    const query = `playwrigt ${randomUUID()}`
    const [ts, rust] = await Promise.all([
      tsCall(query, { kind: 'all' }),
      rustCall(query, { kind: 'all' }),
    ])
    expect(normalize(rust)).toEqual(normalize(ts))
  })

  it('matches plugin and project lanes, language and limit', async () => {
    for (const [kind, query] of [
      ['plugin', `waw plugin ${randomUUID()}`],
      ['project', `database tools ${randomUUID()}`],
    ] as const) {
      const [ts, rust] = await Promise.all([
        tsCall(query, { kind, language: 'TypeScript', limit: 3 }),
        rustCall(query, { kind, language: 'TypeScript', limit: 3 }),
      ])
      expect(normalize(rust)).toEqual(normalize(ts))
    }
  })

  it('matches a direct repository lookup', async () => {
    const [ts, rust] = await Promise.all([
      tsCall('acme/mcp-server', { kind: 'mcp' }),
      rustCall('acme/mcp-server', { kind: 'mcp' }),
    ])
    expect(normalize(rust)).toEqual(normalize(ts))
  })

  it('matches rate limiting and the anonymous quota warning', async () => {
    const query = `rate-limit-${randomUUID()}`
    const rateHandler = (
      _req: import('node:http').IncomingMessage,
      res: import('node:http').ServerResponse,
    ): void => {
      res.writeHead(403, {
        'content-type': 'application/json',
        'x-ratelimit-limit': '10',
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': '1700000000',
      })
      res.end(JSON.stringify({ message: 'API rate limit exceeded' }))
    }
    server.removeAllListeners('request')
    server.on('request', rateHandler)
    try {
      const [ts, rust] = await Promise.all([tsCall(query), rustCall(query)])
      expect(normalize(rust)).toEqual(normalize(ts))
    } finally {
      server.removeAllListeners('request')
      server.on('request', (req, res) => {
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
      })
    }
  })

  it('matches an empty result with the no-token warning', async () => {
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
    const [ts, rust] = await Promise.all([
      tsCall(query, { kind: 'skill' }),
      rustCall(query, { kind: 'skill' }),
    ])
    expect(normalize(rust)).toEqual(normalize(ts))
    process.env.GITHUB_TOKEN = 'test-token'
  })
})
