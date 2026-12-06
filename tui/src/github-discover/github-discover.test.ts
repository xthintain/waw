import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  cleanReadmeExcerpt,
  clearDiscoverSearchCache,
  clearGithubToken,
  correctTypo,
  extractDirectRepo,
  extractMcpHintsFromReadme,
  githubConfigPath,
  inspectGithubRepo,
  maskGithubToken,
  planGithubSearch,
  probeGithubToken,
  rankDiscoverCandidates,
  readGithubTokenState,
  saveGithubToken,
  searchGithubDiscover,
  tokenizeQuery,
  type RawRepoCandidate,
} from './index.js'
import { isOnDemandDesktopTool } from '../agent/tools/desktop/on-demand-policy.js'
import { GITHUB_INSPECT_TOOL, GITHUB_SEARCH_TOOL } from '../plugins/github-discover/index.js'
import { BUILTIN_SKILL_IDS } from '../plugin-hub/skill-book/builtin.js'

function mockResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

describe('github-discover query planner', () => {
  it('detects direct owner/repo and GitHub URLs', () => {
    expect(extractDirectRepo('anthropics/skills')).toBe('anthropics/skills')
    expect(extractDirectRepo('https://github.com/microsoft/playwright-mcp/tree/main')).toBe(
      'microsoft/playwright-mcp',
    )
    expect(extractDirectRepo('https://github.com/search?q=mcp')).toBeUndefined()
    expect(extractDirectRepo('postgres mcp')).toBeUndefined()
  })

  it('splits camelCase, CJK-Latin boundaries, and glued suffixes', () => {
    expect(tokenizeQuery('playwrightMCP')).toEqual(['playwright', 'mcp'])
    expect(tokenizeQuery('playwrightmcp')).toEqual(['playwright', 'mcp'])
    expect(tokenizeQuery('数据库mcp')).toEqual(['数据库', 'mcp'])
    expect(tokenizeQuery('pdfskill')).toEqual(['pdf', 'skill'])
  })

  it('corrects common developer typos conservatively', () => {
    expect(correctTypo('playwrigt')).toBe('playwright')
    expect(correctTypo('postgress')).toBe('postgres')
    expect(correctTypo('kubernets')).toBe('kubernetes')
    expect(correctTypo('anthopic')).toBe('anthropic')
    expect(correctTypo('playwright')).toBeNull()
  })

  it('expands Chinese queries into clean parallel English lanes without broken ORs', () => {
    const plan = planGithubSearch({
      query: '数据库 mcp',
      kind: 'all',
      hasToken: true,
    })
    expect(plan.inferredKind).toBe('mcp')
    expect(plan.translations.some((t) => t.from === '数据库' && t.to.includes('database'))).toBe(
      true,
    )
    expect(plan.lanes.length).toBeGreaterThanOrEqual(3)
    expect(plan.lanes.some((l) => l.api === 'code')).toBe(true)
    for (const lane of plan.lanes) {
      expect(lane.q).not.toMatch(/\bOR\b/)
    }
  })

  it('plans SKILL.md code search lane when token is available', () => {
    const withToken = planGithubSearch({ query: 'pdf', kind: 'skill', hasToken: true })
    expect(withToken.lanes.some((l) => l.api === 'code' && l.q.includes('filename:SKILL.md'))).toBe(
      true,
    )
    const anon = planGithubSearch({ query: 'pdf', kind: 'skill', hasToken: false })
    expect(anon.lanes.some((l) => l.api === 'code')).toBe(false)
  })
})

describe('github-discover fuzzy ranker', () => {
  it('defeats 159k-star interview noise repos when searching for database MCP', () => {
    const plan = planGithubSearch({ query: '数据库 mcp', kind: 'mcp', hasToken: false })
    const candidates: RawRepoCandidate[] = [
      {
        fullName: 'Snailclimb/JavaGuide',
        owner: 'Snailclimb',
        repo: 'JavaGuide',
        url: 'https://github.com/Snailclimb/JavaGuide',
        description: 'Java 面试 & 后端通用面试指南，覆盖计算机基础、数据库、分布式与 AI 应用开发',
        topics: ['java', 'interview', 'ai'],
        stars: 159801,
        forks: 46000,
        language: 'Java',
        license: 'Apache-2.0',
        updatedAt: new Date().toISOString(),
        defaultBranch: 'main',
        archived: false,
        laneHits: [
          { laneId: 'mcp-main', api: 'repos', weight: 1.35, rank: 0, label: 'MCP 主检索' },
        ],
        codePaths: [],
      },
      {
        fullName: 'bytebase/dbhub',
        owner: 'bytebase',
        repo: 'dbhub',
        url: 'https://github.com/bytebase/dbhub',
        description: 'Universal database MCP server for Postgres, MySQL, SQLite, SQL Server',
        topics: ['mcp-server', 'database', 'postgres', 'mysql'],
        stars: 4072,
        forks: 300,
        language: 'TypeScript',
        license: 'MIT',
        updatedAt: new Date().toISOString(),
        defaultBranch: 'main',
        archived: false,
        laneHits: [
          { laneId: 'mcp-main', api: 'repos', weight: 1.35, rank: 2, label: 'MCP 主检索' },
          { laneId: 'mcp-topic', api: 'repos', weight: 1.3, rank: 0, label: 'MCP Topic' },
        ],
        codePaths: [],
      },
    ]

    const ranked = rankDiscoverCandidates(candidates, plan, 5)
    expect(ranked[0]?.fullName).toBe('bytebase/dbhub')
    expect(ranked[0]?.kind).toBe('mcp')
    expect(ranked[0]!.score).toBeGreaterThan(ranked[1]!.score)
  })

  it('elevates multi-skill repo with matching SKILL.md subdir over ebook dump', () => {
    const plan = planGithubSearch({ query: 'pdf', kind: 'skill', hasToken: true })
    const candidates: RawRepoCandidate[] = [
      {
        fullName: 'GrindGold/pdf',
        owner: 'GrindGold',
        repo: 'pdf',
        url: 'https://github.com/GrindGold/pdf',
        description: '计算机经典编程书籍、电子书收集',
        topics: ['pdf', 'books'],
        stars: 4904,
        forks: 1200,
        language: '',
        license: '',
        updatedAt: new Date().toISOString(),
        defaultBranch: 'main',
        archived: false,
        laneHits: [{ laneId: 'skill-main', api: 'repos', weight: 1.25, rank: 0, label: 'main' }],
        codePaths: [],
      },
      {
        fullName: 'anthropics/skills',
        owner: 'anthropics',
        repo: 'skills',
        url: 'https://github.com/anthropics/skills',
        description: 'Official public repository for Agent Skills (SKILL.md)',
        topics: ['agent-skills', 'claude-skills'],
        stars: 12000,
        forks: 900,
        language: 'Python',
        license: 'Apache-2.0',
        updatedAt: new Date().toISOString(),
        defaultBranch: 'main',
        archived: false,
        laneHits: [
          { laneId: 'skill-code-md', api: 'code', weight: 1.55, rank: 0, label: 'code' },
          { laneId: 'skill-topic', api: 'repos', weight: 1.35, rank: 0, label: 'topic' },
        ],
        codePaths: ['skills/pdf/SKILL.md', 'skills/docx/SKILL.md'],
      },
    ]

    const ranked = rankDiscoverCandidates(candidates, plan, 5)
    expect(ranked[0]?.fullName).toBe('anthropics/skills')
    expect(ranked[0]?.kind).toBe('skill')
    expect(ranked[0]?.skillSubdir).toBe('skills/pdf')
    expect(ranked[0]?.installRef).toBe('anthropics/skills/skills/pdf')
  })
})

describe('github-discover credentials', () => {
  let tmpDir: string
  const origEnv = process.env.GITHUB_TOKEN

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'waw-gh-cred-'))
    delete process.env.GITHUB_TOKEN
  })

  afterEach(() => {
    if (origEnv === undefined) delete process.env.GITHUB_TOKEN
    else process.env.GITHUB_TOKEN = origEnv
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('masks tokens and persists with 0600 permissions', async () => {
    expect(maskGithubToken('ghp_1234567890abcdef')).toBe('ghp_••••cdef')
    expect(maskGithubToken('github_pat_abcdef123456')).toBe('github_pat_••••3456')

    const saved = await saveGithubToken(tmpDir, 'ghp_1234567890abcdef')
    expect(saved.configured).toBe(true)
    expect(saved.source).toBe('file')
    expect(saved.tokenHint).toBe('ghp_••••cdef')

    if (process.platform !== 'win32') {
      const mode = statSync(githubConfigPath(tmpDir)).mode & 0o777
      expect(mode).toBe(0o600)
    }

    process.env.GITHUB_TOKEN = 'ghp_envoverride9999'
    const envState = await readGithubTokenState(tmpDir)
    expect(envState.source).toBe('env')
    expect(envState.tokenHint).toBe('ghp_••••9999')
    expect(envState.hasFileToken).toBe(true)

    delete process.env.GITHUB_TOKEN
    const cleared = await clearGithubToken(tmpDir)
    expect(cleared.configured).toBe(false)
    expect(cleared.source).toBe('none')
  })

  it('probes live user and rate limit buckets', async () => {
    await saveGithubToken(tmpDir, 'ghp_testtoken123456')
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/rate_limit')) {
        return mockResponse({
          resources: {
            core: { limit: 5000, remaining: 4990, reset: 1800000000 },
            search: { limit: 30, remaining: 29, reset: 1800000060 },
            code_search: { limit: 10, remaining: 10, reset: 1800000060 },
          },
        })
      }
      if (url.endsWith('/user')) {
        return mockResponse({ login: 'octocat', name: 'The Octocat' }, 200, {
          'x-oauth-scopes': 'public_repo, read:user',
        })
      }
      return mockResponse({}, 404)
    }

    const status = await probeGithubToken(tmpDir, fakeFetch)
    expect(status.valid).toBe(true)
    expect(status.login).toBe('octocat')
    expect(status.rateLimit?.core?.limit).toBe(5000)
    expect(status.rateLimit?.search?.limit).toBe(30)
    expect(status.scopes).toEqual(['public_repo', 'read:user'])
  })
})

describe('github-discover client, inspector & policy wiring', () => {
  beforeEach(() => {
    clearDiscoverSearchCache()
  })

  it('fuses repos + code search and caches repeated calls', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'waw-gh-search-'))
    try {
      await saveGithubToken(tmpDir, 'ghp_searchtoken9876')
      let calls = 0
      const fakeFetch: typeof fetch = async (input) => {
        calls += 1
        const url = String(input)
        if (url.includes('/search/code')) {
          return mockResponse({
            items: [
              {
                path: 'skills/pdf/SKILL.md',
                repository: {
                  full_name: 'anthropics/skills',
                  name: 'skills',
                  owner: { login: 'anthropics' },
                  html_url: 'https://github.com/anthropics/skills',
                  description: 'Agent Skills collection',
                },
              },
            ],
          })
        }
        if (url.includes('/repos/anthropics/skills')) {
          return mockResponse({
            full_name: 'anthropics/skills',
            name: 'skills',
            owner: { login: 'anthropics' },
            stargazers_count: 15000,
            topics: ['agent-skills'],
            pushed_at: new Date().toISOString(),
          })
        }
        return mockResponse({
          items: [
            {
              full_name: 'anthropics/skills',
              name: 'skills',
              owner: { login: 'anthropics' },
              html_url: 'https://github.com/anthropics/skills',
              description: 'Official Agent Skills (SKILL.md)',
              topics: ['agent-skills'],
              stargazers_count: 15000,
              pushed_at: new Date().toISOString(),
            },
          ],
        })
      }

      const first = await searchGithubDiscover(
        { query: 'pdf', kind: 'skill', configDir: tmpDir },
        fakeFetch,
      )
      expect(first.authMode).toBe('token')
      expect(first.cached).toBe(false)
      expect(first.hits[0]?.fullName).toBe('anthropics/skills')
      expect(first.hits[0]?.skillSubdir).toBe('skills/pdf')

      const callsAfterFirst = calls
      const second = await searchGithubDiscover(
        { query: 'pdf', kind: 'skill', configDir: tmpDir },
        fakeFetch,
      )
      expect(second.cached).toBe(true)
      expect(calls).toBe(callsAfterFirst)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('extracts README excerpt and MCP npx/uvx hints on inspect', async () => {
    const cleaned = cleanReadmeExcerpt('[![CI](https://x/y.svg)](https://x)\n\n# Title\n\nHello')
    expect(cleaned.excerpt).toBe('# Title\n\nHello')

    const hints = extractMcpHintsFromReadme(
      'Run `npx -y @playwright/mcp@latest` or `uvx mcp-server-fetch`.',
    )
    expect(hints.map((h) => `${h.command} ${h.args?.join(' ')}`)).toEqual([
      'npx -y @playwright/mcp@latest',
      'uvx mcp-server-fetch',
    ])

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/repos/microsoft/playwright-mcp')) {
        return mockResponse({
          full_name: 'microsoft/playwright-mcp',
          name: 'playwright-mcp',
          owner: { login: 'microsoft' },
          description: 'Playwright MCP server',
          topics: ['mcp-server', 'playwright'],
          stargazers_count: 25000,
          default_branch: 'main',
          pushed_at: new Date().toISOString(),
        })
      }
      if (url.includes('/git/trees/main')) {
        return mockResponse({
          tree: [
            { path: 'README.md', type: 'blob' },
            { path: 'package.json', type: 'blob' },
          ],
        })
      }
      if (url.endsWith('/README.md')) {
        return new Response('# Playwright MCP\n\nRun `npx -y @playwright/mcp`', { status: 200 })
      }
      if (url.endsWith('/package.json')) {
        return new Response(
          JSON.stringify({
            name: '@playwright/mcp',
            bin: 'cli.js',
            dependencies: { '@modelcontextprotocol/sdk': '^1.0.0' },
          }),
          { status: 200 },
        )
      }
      return mockResponse({}, 404)
    }

    const detail = await inspectGithubRepo({ repo: 'microsoft/playwright-mcp' }, fakeFetch)
    expect(detail.kind).toBe('mcp')
    expect(
      detail.installSuggestions.some((s) => s.kind === 'mcp-stdio' && s.command === 'npx'),
    ).toBe(true)
  })

  it('registers model tools as on-demand and ships waw-github-discover builtin skill', () => {
    expect(isOnDemandDesktopTool(GITHUB_SEARCH_TOOL)).toBe(true)
    expect(isOnDemandDesktopTool(GITHUB_INSPECT_TOOL)).toBe(true)
    expect(BUILTIN_SKILL_IDS).toContain('waw-github-discover')
    // Must appear within the first 25 slots so it is always visible in the prompt index.
    expect(BUILTIN_SKILL_IDS.indexOf('waw-github-discover')).toBeLessThan(10)
  })
})
