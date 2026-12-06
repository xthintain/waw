import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { handleGithubDiscoverRoutes } from './github-discover-routes.js'
import { classifyCandidate } from '../github-discover/index.js'

async function startServer(
  configDir: string,
  loopback: boolean,
): Promise<{ server: Server; baseUrl: string }> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    void handleGithubDiscoverRoutes(req, res, url, { configDir, loopback }).then((handled) => {
      if (!handled) {
        res.writeHead(404)
        res.end('not found')
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  return { server, baseUrl: `http://127.0.0.1:${port}` }
}

describe('handleGithubDiscoverRoutes', () => {
  let tmpDir: string
  let server: Server | null = null

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'waw-gh-routes-'))
  })

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()))
      server = null
    }
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('refuses token writes and clears from non-loopback peers', async () => {
    const started = await startServer(tmpDir, false)
    server = started.server

    const postRes = await fetch(`${started.baseUrl}/github-discover/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'ghp_1234567890abcdef' }),
    })
    expect(postRes.status).toBe(403)

    const delRes = await fetch(`${started.baseUrl}/github-discover/token`, { method: 'DELETE' })
    expect(delRes.status).toBe(403)
  })

  it('validates search and inspect required params and serves masked token state', async () => {
    const started = await startServer(tmpDir, true)
    server = started.server

    const tokenRes = await fetch(`${started.baseUrl}/github-discover/token`)
    expect(tokenRes.status).toBe(200)
    const tokenJson = (await tokenRes.json()) as { ok: boolean; status: { configured: boolean } }
    expect(tokenJson.ok).toBe(true)
    expect(typeof tokenJson.status.configured).toBe('boolean')

    const badSearch = await fetch(`${started.baseUrl}/github-discover/search?q=`)
    expect(badSearch.status).toBe(400)

    const badInspect = await fetch(`${started.baseUrl}/github-discover/inspect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    expect(badInspect.status).toBe(400)
  })

  it('classifies camelCase skill repositories like BrowserSkill accurately', () => {
    const result = classifyCandidate({
      fullName: 'Tencent/BrowserSkill',
      owner: 'Tencent',
      repo: 'BrowserSkill',
      url: 'https://github.com/Tencent/BrowserSkill',
      description: 'Let AI agents use your real, logged-in browser',
      topics: ['browser', 'ai-agents'],
      stars: 10943,
      forks: 500,
      language: 'TypeScript',
      license: 'MIT',
      updatedAt: new Date().toISOString(),
      defaultBranch: 'main',
      archived: false,
      laneHits: [],
      codePaths: [],
    })
    expect(result.kind).toBe('skill')
  })
})
