import { createServer, type Server } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadConfig } from '../src/config/index.js'
import { createHostSession } from '../src/host/session.js'
import { handlePluginRoutes } from '../src/host/plugin-routes.js'
import { sendJson } from '../src/host/http-io.js'
import type { HostDeps } from '../src/host/host-deps.js'
import { loadPlugins } from '../src/plugin/loader.js'
import type { PluginHost } from '../src/plugin/host.js'
import type { ServerRow } from '../src/plugin/model.js'
import { createPluginLogStore, type PluginLogEntry } from '../src/plugin/plugin-log.js'

const servers: Server[] = []
const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function spyHost(): PluginHost {
  return {
    mount: () => {},
    status: () => {},
    unmount: () => {},
    open: () => {},
    close: () => {},
    closeOf: () => () => {},
  }
}

async function startRouteHarness(session: Partial<HostDeps['session']>): Promise<string> {
  const deps = { session, INSTANCE: 'test-instance' } as unknown as HostDeps
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    void (async () => {
      if (await handlePluginRoutes(req, res, url, deps)) return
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

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  )
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('loadPlugins instrumentation', () => {
  it('emits discover, import, eval, mount, unload, control, and error+stack logs', async () => {
    const primary = makeTempDir('waw-log-primary-')
    const extra = makeTempDir('waw-log-extra-')
    const badPkg = join(primary, 'badpkg')
    mkdirSync(badPkg, { recursive: true })
    writeFileSync(join(badPkg, 'plugin.json'), JSON.stringify({ entry: '../escape.mjs' }), 'utf8')
    writeFileSync(join(primary, 'core-manager.plugin.mjs'), 'export default () => {}', 'utf8')
    writeFileSync(join(primary, 'off.plugin.mjs'), 'export default () => {}', 'utf8')
    writeFileSync(
      join(primary, 'good.plugin.mjs'),
      `export default (api) => {
        api.mount({ uiId: 'good.panel', plugin: api.name, title: 'Good', slot: 'panel', lifecycle: 'active', pids: [], render: () => null })
        return () => { throw new Error('teardown boom') }
      }`,
      'utf8',
    )
    writeFileSync(
      join(primary, 'boom.plugin.mjs'),
      `export default () => { throw new Error('factory explosion') }`,
      'utf8',
    )
    writeFileSync(join(extra, 'good.plugin.mjs'), 'export default () => {}', 'utf8')

    const logFile = join(makeTempDir('waw-log-out-'), 'plugins.jsonl')
    const store = createPluginLogStore({ filePath: logFile })

    const res = await loadPlugins({
      dir: primary,
      extraDirs: [extra],
      host: spyHost(),
      disabled: ['off'],
      logger: store,
      servers: (): ServerRow[] => [],
      addServer: async () => ({ ok: true }),
    })

    expect(res.loaded).toEqual(['good'])
    expect(res.disabled).toEqual(['off'])
    expect(res.failed.map((f) => f.file)).toEqual(['boom.plugin.mjs'])

    await res.control.scanSlash()
    expect((await res.control.disable('good')).ok).toBe(true)
    expect((await res.control.disable('good')).ok).toBe(false)
    expect((await res.control.reload('off')).ok).toBe(false)
    expect((await res.control.enable('off')).ok).toBe(true)

    const logs = store.query()
    expect(logs.some((e) => e.stage === 'discover' && e.message.includes('core-manager'))).toBe(
      true,
    )
    expect(
      logs.some(
        (e) => e.stage === 'discover' && e.level === 'debug' && e.message.includes('shadowed'),
      ),
    ).toBe(true)
    expect(
      logs.some(
        (e) => e.stage === 'discover' && e.level === 'warn' && e.message.includes('escaping'),
      ),
    ).toBe(true)
    expect(
      logs.some((e) => e.stage === 'discover' && e.plugin === 'off' && e.message.includes('skip')),
    ).toBe(true)
    expect(
      logs.some((e) => e.stage === 'import' && e.plugin === 'good' && e.durationMs !== undefined),
    ).toBe(true)
    expect(
      logs.some((e) => e.stage === 'eval' && e.plugin === 'good' && e.durationMs !== undefined),
    ).toBe(true)
    expect(
      logs.some(
        (e) => e.stage === 'mount' && e.plugin === 'good' && e.message.includes('state=loaded'),
      ),
    ).toBe(true)

    const evalErr = logs.find(
      (e) => e.stage === 'eval' && e.level === 'error' && e.plugin === 'boom',
    )
    expect(evalErr?.message).toContain('factory explosion')
    expect(evalErr?.detail).toContain('Error: factory explosion')

    expect(
      logs.some(
        (e) => e.stage === 'unload' && e.level === 'warn' && e.message.includes('teardown boom'),
      ),
    ).toBe(true)
    expect(
      logs.some(
        (e) => e.stage === 'control' && e.plugin === 'good' && e.message.includes('disable'),
      ),
    ).toBe(true)
    expect(logs.some((e) => e.stage === 'control' && e.message.includes('scanSlash'))).toBe(true)
  })
})

describe('createHostSession plugin logs', () => {
  it('writes JSONL logs for boot, failures, pluginSource, and pluginModule hit/404', async () => {
    const root = makeTempDir('waw-host-logs-')
    const pluginsDir = join(root, 'plugins')
    mkdirSync(pluginsDir, { recursive: true })
    const secretSourceText = 'export default function demo() { /* UNIQUE_SOURCE_BODY */ }'
    writeFileSync(join(pluginsDir, 'demo.plugin.mjs'), secretSourceText, 'utf8')
    writeFileSync(join(pluginsDir, 'broken.plugin.mjs'), `throw new Error('import crash')`, 'utf8')
    writeFileSync(join(root, 'config.json'), JSON.stringify({ plugins: {} }, null, 2), 'utf8')

    const base = loadConfig()
    const session = createHostSession({
      ...base,
      configDir: root,
      plugins: { ...base.plugins, storePath: join(root, 'plugins.json'), disabledPlugins: [] },
    })

    try {
      await session.ready
      const srcHit = session.pluginSource('demo')
      expect(srcHit.ok).toBe(true)
      const modHit = session.pluginModule('demo.plugin.mjs')
      expect(modHit.ok).toBe(true)
      const modMiss = session.pluginModule('missing.plugin.mjs')
      expect(modMiss.ok).toBe(false)

      const logs = session.pluginLogs()
      expect(logs.some((e) => e.stage === 'discover')).toBe(true)
      expect(logs.some((e) => e.stage === 'import' && e.plugin === 'demo')).toBe(true)
      expect(logs.some((e) => e.stage === 'eval' && e.plugin === 'demo')).toBe(true)
      expect(logs.some((e) => e.stage === 'mount' && e.plugin === 'demo')).toBe(true)

      const brokenErr = logs.find(
        (e) => e.stage === 'import' && e.level === 'error' && e.plugin === 'broken',
      )
      expect(brokenErr?.message).toContain('import crash')
      expect(brokenErr?.detail).toContain('import crash')

      const srcLogs = logs.filter((e) => e.stage === 'resolve' && e.plugin === 'demo')
      expect(srcLogs.length).toBeGreaterThan(0)
      expect(JSON.stringify(srcLogs)).not.toContain('UNIQUE_SOURCE_BODY')

      expect(
        logs.some((e) => e.stage === 'resolve' && e.message.includes('pluginModule hit')),
      ).toBe(true)
      const missLog = logs.find(
        (e) => e.stage === 'resolve' && e.message.includes('pluginModule miss (404)'),
      )
      expect(missLog?.detail).toContain(pluginsDir)

      const jsonlPath = join(root, 'logs', 'plugins.jsonl')
      const lines = readFileSync(jsonlPath, 'utf8')
        .split('\n')
        .filter((l) => l.trim().length > 0)
        .map((l) => JSON.parse(l) as PluginLogEntry)
      expect(lines.length).toBeGreaterThanOrEqual(5)
    } finally {
      await session.dispose()
    }
  }, 30_000)
})

describe('/plugin-logs HTTP routes and fetch instrumentation', () => {
  it('logs /plugin-files and /plugin-modules without tokens, ingests+redacts, filters, and clears', async () => {
    const root = makeTempDir('waw-route-logs-')
    const jsonlPath = join(root, 'logs', 'plugins.jsonl')
    const store = createPluginLogStore({ filePath: jsonlPath })
    const secretToken = 'super-secret-host-token-12345'

    const base = await startRouteHarness({
      feed: {} as HostDeps['session']['feed'],
      pluginFiles: () => [
        { name: 'demo', file: 'demo.plugin.mjs', dir: root, state: 'loaded' as const },
      ],
      pluginModule: (file: string) =>
        file === 'demo.plugin.mjs'
          ? {
              ok: true as const,
              file,
              body: 'export default () => {}',
              contentType: 'text/javascript; charset=utf-8',
            }
          : { ok: false as const, reason: `no plugin module named "${file}"` },
      pluginLogs: (filter) => store.query(filter),
      appendPluginLog: (entry) => store.ingest(entry),
      clearPluginLogs: () => store.clear(),
    })

    const filesRes = await fetch(`${base}/plugin-files`, {
      headers: { 'X-WAW-Token': secretToken },
    })
    expect(filesRes.status).toBe(200)

    const modRes = await fetch(`${base}/plugin-modules/demo.plugin.mjs`, {
      headers: { 'X-WAW-Token': secretToken, Authorization: `Bearer ${secretToken}` },
    })
    expect(modRes.status).toBe(200)

    const missRes = await fetch(`${base}/plugin-modules/missing.plugin.mjs`, {
      headers: { 'X-WAW-Token': secretToken },
    })
    expect(missRes.status).toBe(404)

    const badPost = await fetch(`${base}/plugin-logs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: '   ' }),
    })
    expect(badPost.status).toBe(400)

    const badLevelPost = await fetch(`${base}/plugin-logs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'hello', level: 'fatal' }),
    })
    expect(badLevelPost.status).toBe(400)

    const postSingle = await fetch(`${base}/plugin-logs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        side: 'ui',
        level: 'error',
        stage: 'extras',
        plugin: 'wall',
        message: 'failed with Authorization: Bearer top-secret-value',
        detail: 'img=data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUA',
      }),
    })
    expect(postSingle.status).toBe(200)
    expect(await postSingle.json()).toEqual({ ok: true, count: 1 })

    const postBatch = await fetch(`${base}/plugin-logs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        entries: [
          { plugin: 'wall', level: 'info', stage: 'mount', message: 'mounted wall' },
          { plugin: 'other', level: 'error', stage: 'eval', message: 'other error' },
        ],
      }),
    })
    expect(postBatch.status).toBe(200)
    expect(await postBatch.json()).toEqual({ ok: true, count: 2 })

    const allLogsRes = await fetch(`${base}/plugin-logs`)
    expect(allLogsRes.status).toBe(200)
    const allBody = (await allLogsRes.json()) as {
      ok: boolean
      logs: PluginLogEntry[]
      total: number
    }
    expect(allBody.ok).toBe(true)
    expect(allBody.total).toBe(allBody.logs.length)
    expect(JSON.stringify(allBody.logs)).not.toContain(secretToken)
    expect(
      allBody.logs.some((e) => e.stage === 'fetch' && e.message.includes('GET /plugin-files')),
    ).toBe(true)
    expect(
      allBody.logs.some(
        (e) => e.stage === 'fetch' && e.message.includes('GET /plugin-modules/demo.plugin.mjs'),
      ),
    ).toBe(true)
    expect(
      allBody.logs.some(
        (e) => e.stage === 'fetch' && e.level === 'warn' && e.message.includes('404'),
      ),
    ).toBe(true)

    const filteredRes = await fetch(`${base}/plugin-logs?side=ui&level=error&plugin=wall&limit=10`)
    expect(filteredRes.status).toBe(200)
    const filteredBody = (await filteredRes.json()) as {
      ok: boolean
      logs: PluginLogEntry[]
      total: number
    }
    expect(filteredBody.total).toBe(1)
    const entry = filteredBody.logs[0]!
    expect(entry.message).not.toContain('top-secret-value')
    expect(entry.message).toContain('[REDACTED]')
    expect(entry.detail).toContain('[redacted-data-url; len=')
    expect(entry.detail).not.toContain('iVBORw0KGgo')

    const delRes = await fetch(`${base}/plugin-logs`, { method: 'DELETE' })
    expect(delRes.status).toBe(200)
    expect(await delRes.json()).toEqual({ ok: true })
    expect(store.size()).toBe(0)
    expect(readFileSync(jsonlPath, 'utf8')).toBe('')
  })

  it('returns 503 when session does not expose plugin log methods', async () => {
    const base = await startRouteHarness({ feed: {} as HostDeps['session']['feed'] })
    expect((await fetch(`${base}/plugin-logs`)).status).toBe(503)
    expect(
      (
        await fetch(`${base}/plugin-logs`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ message: 'x' }),
        })
      ).status,
    ).toBe(503)
    expect((await fetch(`${base}/plugin-logs`, { method: 'DELETE' })).status).toBe(503)
  })
})
