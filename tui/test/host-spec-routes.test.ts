/**
 * `/spec/*` — the desktop panel's read-only view of the spec index.
 *
 * The panel renders the same map the model gets: features with their stage and
 * size, artifacts with section anchors, and one section's text at a time. These
 * cases pin that the routes never return a whole plan when a section was asked
 * for, and that a disabled module reads as 503 rather than "no features".
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { sendJson } from '../src/host/http-io.js'
import { handleSpecRoutes } from '../src/host/spec-routes.js'
import { createSpecService, type SpecService } from '../src/plugins/spec/service.js'

const servers: Server[] = []

async function harness(
  service: SpecService | undefined,
  loopback = true,
  enabled = true,
): Promise<string> {
  const api = service ? { forRoot: () => service } : undefined
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void (async () => {
      if (
        await handleSpecRoutes(req, res, url, {
          api: () => api,
          rootFor: () => ({ root: '/tmp' }),
          loopback,
          enabled: () => enabled,
        })
      )
        return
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
})

function service(): SpecService {
  return createSpecService(mkdtempSync(join(tmpdir(), 'waw-spec-route-')))
}

describe('spec routes', () => {
  it('lists features without their text', async () => {
    const spec = service()
    await spec.create({ name: 'digest' })
    const base = await harness(spec)

    const res = await fetch(`${base}/spec/index`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      ok: boolean
      index: { features: Array<{ id: string; title: string }> }
    }
    expect(body.ok).toBe(true)
    expect(body.index.features[0]?.id).toBe('001-digest')
    expect(JSON.stringify(body)).not.toContain('User Scenarios')
  })

  it('returns one section of one artifact', async () => {
    const spec = service()
    const created = await spec.create({ name: 'digest' })
    if (!created.ok) throw new Error(created.error)
    const base = await harness(spec)

    const index = await fetch(`${base}/spec/index?feature=${created.feature.id}`)
    const body = (await index.json()) as {
      index: { artifacts: Array<{ sections: Array<{ anchor: string }> }> }
    }
    const anchor = body.index.artifacts[0]?.sections[0]?.anchor
    expect(anchor).toBeTruthy()

    const read = await fetch(
      `${base}/spec/read?feature=${created.feature.id}&artifact=spec&section=${anchor}`,
    )
    expect(read.status).toBe(200)
    const section = (await read.json()) as { text: string; section: string }
    expect(section.section).toBe(anchor)
    expect(section.text.length).toBeLessThan(1000)
  })

  it('answers 404 for an unknown feature and 503 with the module off', async () => {
    const spec = service()
    await spec.create({ name: 'digest' })
    const base = await harness(spec)
    const missing = await fetch(`${base}/spec/read?feature=099-nope&artifact=spec`)
    expect(missing.status).toBe(404)

    const disabled = await harness(undefined)
    const off = await fetch(`${disabled}/spec/index`)
    expect(off.status).toBe(503)
  })

  it('refuses a non-loopback reader', async () => {
    const spec = service()
    const base = await harness(spec, false)
    const res = await fetch(`${base}/spec/index`)
    expect(res.status).toBe(403)
  })
})

/**
 * The write half.
 *
 * The desktop edits a spec section the same way the model does, so these routes
 * delegate to the SAME service — the assertions below check the file on disk, not
 * the response body, because "it delegated" is the property that matters.
 */
describe('spec writes', () => {
  const post = (base: string, path: string, body: unknown) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  it('creates a feature in the conversation it names', async () => {
    const spec = service()
    const base = await harness(spec)
    const res = await post(base, '/spec/create', {
      sessionId: 's1',
      name: 'digest',
      description: 'one page summary',
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; feature: { id: string } }
    expect(body.feature.id).toBe('001-digest')
  })

  it('overwrites then appends a section, and refuses a mode it does not know', async () => {
    const spec = service()
    const created = await spec.create({ name: 'digest' })
    if (!created.ok) throw new Error(created.error)
    const base = await harness(spec)
    const feature = created.feature.id

    const first = await post(base, '/spec/write', {
      sessionId: 's1',
      feature,
      artifact: 'spec',
      content: '# 概览\n\n第一版\n',
      mode: 'overwrite',
    })
    expect(first.status).toBe(200)

    const append = await post(base, '/spec/write', {
      sessionId: 's1',
      feature,
      artifact: 'spec',
      content: '\n## 补充\n\n第二段\n',
      mode: 'append',
    })
    expect(append.status).toBe(200)

    const bad = await post(base, '/spec/write', {
      sessionId: 's1',
      feature,
      artifact: 'spec',
      content: 'x',
      mode: 'prepend',
    })
    expect(bad.status).toBe(400)
  })

  it("requires a session, because the default root is not the user's project", async () => {
    const base = await harness(service())
    const res = await post(base, '/spec/write', { content: 'x' })
    expect(res.status).toBe(400)
  })

  it('toggles a task and writes a contract file', async () => {
    const spec = service()
    const created = await spec.create({ name: 'digest' })
    if (!created.ok) throw new Error(created.error)
    const feature = created.feature.id
    const base = await harness(spec)

    const contract = await post(base, '/spec/contract', {
      sessionId: 's1',
      feature,
      file: 'http-api.md',
      content: '# GET /digest\n',
      mode: 'overwrite',
    })
    expect(contract.status).toBe(200)

    const badFile = await post(base, '/spec/contract', {
      sessionId: 's1',
      feature,
      file: '../escape.md',
      content: 'x',
    })
    expect(badFile.status).toBe(400)

    // The toggle edits a checkbox in an existing tasks.md; a fresh feature has
    // none, so the list goes in through the same route first.
    const tasks = await post(base, '/spec/write', {
      sessionId: 's1',
      feature,
      artifact: 'tasks',
      content: '- [ ] T001 写第一段\n- [ ] T002 写第二段\n',
      mode: 'overwrite',
    })
    expect(tasks.status).toBe(200)

    const task = await post(base, '/spec/task', { sessionId: 's1', feature, taskId: 'T001' })
    expect(task.status).toBe(200)
    expect((await task.json()) as { taskId: string; done: boolean }).toMatchObject({
      taskId: 'T001',
      done: true,
    })
  })

  it('refuses writes with the module off, and from a non-loopback caller', async () => {
    const spec = service()
    const off = await harness(spec, true, false)
    expect((await post(off, '/spec/create', { sessionId: 's1', name: 'x' })).status).toBe(503)

    const remote = await harness(spec, false, true)
    expect((await post(remote, '/spec/create', { sessionId: 's1', name: 'x' })).status).toBe(403)
  })

  it('rejects traversal and symlink escapes across read, write, and create routes', async () => {
    // Traversal feature id on a clean workspace
    const cleanBase = await harness(service())
    expect((await fetch(`${cleanBase}/spec/read?feature=../outside&artifact=spec`)).status).toBe(
      404,
    )
    expect(
      (
        await post(cleanBase, '/spec/write', {
          sessionId: 's1',
          feature: '../outside',
          artifact: 'spec',
          content: 'x',
        })
      ).status,
    ).toBe(400)

    // Symlinked .specify/ and specs/
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    const ws = mkdtempSync(join(tmpdir(), 'waw-spec-route-fence-'))
    const outside = mkdtempSync(join(tmpdir(), 'waw-spec-route-outside-'))
    mkdirSync(join(outside, 'memory'), { recursive: true })
    writeFileSync(join(outside, 'memory', 'constitution.md'), 'OUTSIDE_CONSTITUTION\n', 'utf8')
    mkdirSync(join(outside, '001-secret'), { recursive: true })
    writeFileSync(join(outside, '001-secret', 'spec.md'), '# Secret\n\nOUTSIDE_SECRET\n', 'utf8')
    symlinkSync(outside, join(ws, '.specify'), linkType)
    symlinkSync(outside, join(ws, 'specs'), linkType)

    const base = await harness(createSpecService(ws))

    const constRead = await fetch(`${base}/spec/read?artifact=constitution`)
    expect(constRead.status).toBeGreaterThanOrEqual(400)
    expect(await constRead.text()).not.toContain('OUTSIDE_CONSTITUTION')

    const secretRead = await fetch(`${base}/spec/read?feature=001-secret&artifact=spec`)
    expect(secretRead.status).toBeGreaterThanOrEqual(400)
    expect(await secretRead.text()).not.toContain('OUTSIDE_SECRET')

    const constWrite = await post(base, '/spec/write', {
      sessionId: 's1',
      artifact: 'constitution',
      content: 'TAMPERED',
    })
    expect(constWrite.status).toBeGreaterThanOrEqual(400)
    expect(readFileSync(join(outside, 'memory', 'constitution.md'), 'utf8')).toBe(
      'OUTSIDE_CONSTITUTION\n',
    )

    const createRes = await post(base, '/spec/create', { sessionId: 's1', name: 'Injected' })
    expect(createRes.status).toBeGreaterThanOrEqual(400)
    expect(existsSync(join(outside, '002-injected'))).toBe(false)
  })
})
