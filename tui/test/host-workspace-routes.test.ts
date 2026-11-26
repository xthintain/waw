/**
 * `POST /workspace` — the one place a conversation's root is chosen.
 *
 * The desktop posts a project's location here before a turn. A local project
 * used to post `null`, which meant every conversation ran in the host's cwd no
 * matter which project the sidebar showed; these cases pin that an absolute
 * directory binds THAT conversation, and that a location the host cannot use is
 * refused rather than silently ignored.
 */
import { mkdtemp, stat } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The route module pulls in the meta database, whose `node:sqlite` import the
// test runner cannot load. Only the project upsert is captured: these cases
// pin path handling and the project kind that gets written.
const { upserted } = vi.hoisted(() => ({ upserted: [] as Array<Record<string, unknown>> }))
vi.mock('../src/local/meta-db.js', () => ({
  upsertMetaProject: (_dir: string, project: Record<string, unknown>) => {
    upserted.push(project)
  },
}))

import { handleWorkspaceRoutes } from '../src/host/workspace-routes.js'
import { sendJson } from '../src/host/http-io.js'
import { clearSessionWorkspaces, getSessionWorkspace } from '../src/agent/session-workspace.js'
import type { HostDeps } from '../src/host/host-deps.js'

const servers: Server[] = []

async function harness(): Promise<string> {
  const deps = {
    session: { feed: {} },
    configDir: await mkdtemp(join(tmpdir(), 'waw-host-ws-')),
    loadRemoteBridge: async () => ({ warmRemoteAgent: () => undefined }),
  } as unknown as HostDeps
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void (async () => {
      if (await handleWorkspaceRoutes(req, res, url, deps)) return
      sendJson(res, 404, { ok: false, message: 'not found' })
    })().catch((err: unknown) => {
      sendJson(res, 500, { message: err instanceof Error ? err.message : String(err) })
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return `http://127.0.0.1:${port}`
}

const post = (base: string, body: unknown) =>
  fetch(`${base}/workspace`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

afterEach(async () => {
  clearSessionWorkspaces()
  upserted.length = 0
  await Promise.all(
    servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  )
})

describe('POST /workspace', () => {
  it('binds a local project directory to the conversation that asked', async () => {
    const base = await harness()
    const root = await mkdtemp(join(tmpdir(), 'waw-project-'))
    const res = await post(base, { sessionId: 'conv-local', location: root })
    expect(res.status).toBe(200)
    expect(getSessionWorkspace('conv-local')).toEqual({ kind: 'local', root })
    // Another conversation stays unbound: the root is not a process-wide value.
    expect(getSessionWorkspace('conv-other')).toBeNull()
  })

  it('binds a remote location exactly as before', async () => {
    const base = await harness()
    const res = await post(base, {
      sessionId: 'conv-remote',
      location: 'ssh://edge/data/ws',
    })
    expect(res.status).toBe(200)
    expect(getSessionWorkspace('conv-remote')).toEqual({
      kind: 'remote',
      sshHost: 'edge',
      root: '/data/ws',
    })
  })

  it('clears only the conversation that posted an empty location', async () => {
    const base = await harness()
    const root = await mkdtemp(join(tmpdir(), 'waw-project-'))
    await post(base, { sessionId: 'a', location: root })
    await post(base, { sessionId: 'b', location: root })
    const res = await post(base, { sessionId: 'a', location: '' })
    expect(res.status).toBe(200)
    expect(getSessionWorkspace('a')).toBeNull()
    expect(getSessionWorkspace('b')).toEqual({ kind: 'local', root })
  })

  it('creates a relative project under ~/projects and binds it', async () => {
    const base = await harness()
    const home = await mkdtemp(join(tmpdir(), 'waw-home-'))
    vi.stubEnv('HOME', home)
    // `os.homedir()` reads USERPROFILE on Windows, not HOME; hoist both so the
    // relative project lands under the temp home on either platform.
    if (process.platform === 'win32') vi.stubEnv('USERPROFILE', home)
    try {
      const res = await post(base, { sessionId: 'conv', location: 'some/project' })
      expect(res.status).toBe(200)
      const root = join(home, 'projects', 'some', 'project')
      expect(getSessionWorkspace('conv')).toEqual({ kind: 'local', root })
      expect((await stat(root)).isDirectory()).toBe(true)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('refuses a relative path that climbs out of ~/projects', async () => {
    const base = await harness()
    const res = await post(base, { sessionId: 'conv', location: '../elsewhere' })
    expect(res.status).toBe(400)
    expect(getSessionWorkspace('conv')).toBeNull()
  })

  it('refuses a directory that does not exist', async () => {
    const base = await harness()
    const res = await post(base, {
      sessionId: 'conv',
      location: join(tmpdir(), 'waw-missing-project-dir'),
    })
    expect(res.status).toBe(400)
    expect(getSessionWorkspace('conv')).toBeNull()
  })

  it('stores a 工程树 project as kind tree instead of collapsing it to local', async () => {
    const base = await harness()
    const res = await fetch(`${base}/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'p-tree',
        name: 'tree',
        kind: 'tree',
        location: '~/projects/eng/demo',
        pinned: false,
        archived: false,
        createdAt: 1,
      }),
    })
    expect(res.status).toBe(200)
    expect(upserted).toEqual([
      expect.objectContaining({ id: 'p-tree', kind: 'tree', location: '~/projects/eng/demo' }),
    ])
  })
})
