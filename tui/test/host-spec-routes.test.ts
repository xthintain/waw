/**
 * `/spec/*` — the desktop panel's read-only view of the spec index.
 *
 * The panel renders the same map the model gets: features with their stage and
 * size, artifacts with section anchors, and one section's text at a time. These
 * cases pin that the routes never return a whole plan when a section was asked
 * for, and that a disabled module reads as 503 rather than "no features".
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { sendJson } from '../src/host/http-io.js'
import { handleSpecRoutes } from '../src/host/spec-routes.js'
import { createSpecService, type SpecService } from '../src/plugins/spec/service.js'

const servers: Server[] = []

async function harness(service: SpecService | undefined, loopback = true): Promise<string> {
  const api = service ? { forRoot: () => service } : undefined
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void (async () => {
      if (
        await handleSpecRoutes(req, res, url, {
          api: () => api,
          rootFor: () => ({ root: '/tmp' }),
          loopback,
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
