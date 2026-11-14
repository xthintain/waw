/**
 * The `/skills/builtin` routes.
 *
 * The books themselves are covered by the skill-book tests; these cases are
 * about the seam: what a save reports, which ids are refused, the size ceiling,
 * and that a polish never leaves the frontmatter in the model's hands.
 */
import { createServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'

import { SkillEditTooLarge } from '../plugin-hub/skill-book/index.js'
import type { BuiltinSkillDetail } from '../feed/types.js'
import type { PolishProvider } from '../agent/skill-book-polish.js'
import { handleBuiltinSkillRoutes, type BuiltinSkillRouteDeps } from './builtin-skill-routes.js'
import { sendJson } from './http-io.js'

const SHIPPED =
  '---\nname: waw-tools\ndescription: shipped description\n---\n\n# Tools\n\nShipped body.\n'

function detail(over: Partial<BuiltinSkillDetail> = {}): BuiltinSkillDetail {
  return {
    id: 'waw-tools',
    name: 'waw-tools',
    description: 'shipped description',
    descriptionDefault: 'shipped description',
    edited: false,
    enabled: true,
    files: ['SKILL.md'],
    bytes: Buffer.byteLength(SHIPPED, 'utf8'),
    metaWarning: false,
    baseChanged: false,
    text: SHIPPED,
    baseText: SHIPPED,
    mtimeMs: 0,
    ...over,
  }
}

function fakeProvider(answer: string | Error): { provider: PolishProvider; calls: number[] } {
  const calls: number[] = []
  return {
    calls,
    provider: {
      async *stream() {
        calls.push(1)
        if (answer instanceof Error) throw answer
        yield { type: 'text', text: answer }
      },
    },
  }
}

const servers: Array<{ close: () => Promise<void> }> = []

async function harness(overrides: Partial<BuiltinSkillRouteDeps> = {}): Promise<{
  base: string
  saved: Array<{ id: string; text: string }>
}> {
  const saved: Array<{ id: string; text: string }> = []
  const state = { current: detail() }
  const deps: BuiltinSkillRouteDeps = {
    loopback: true,
    list: () => [state.current],
    read: (id) => (id === state.current.id ? state.current : null),
    save: async (id, text) => {
      saved.push({ id, text })
      state.current =
        text.trim() === '' || text.trim() === SHIPPED.trim()
          ? detail()
          : detail({
              edited: true,
              text,
              description: 'my description',
              metaWarning: !text.trimStart().startsWith('---'),
            })
      return state.current
    },
    provider: () => ({ ok: false, reason: '未配置默认模型的 API Key' }),
    ...overrides,
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void handleBuiltinSkillRoutes(req, res, url, deps)
      .then((handled) => {
        if (!handled) sendJson(res, 404, { ok: false })
      })
      .catch((err) => sendJson(res, 500, { ok: false, message: String(err) }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  servers.push({ close: () => new Promise((resolve) => server.close(() => resolve())) })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return { base: `http://127.0.0.1:${port}`, saved }
}

async function post(base: string, path: string, body: unknown = {}): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close()
})

describe('GET /skills/builtin', () => {
  it('lists the builtin books', async () => {
    const h = await harness()
    const res = await fetch(`${h.base}/skills/builtin`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; skills: Array<{ id: string }> }
    expect(body.ok).toBe(true)
    expect(body.skills.map((s) => s.id)).toEqual(['waw-tools'])
  })

  it('returns one book in full, both texts', async () => {
    const h = await harness()
    const res = await fetch(`${h.base}/skills/builtin/waw-tools`)
    const body = (await res.json()) as { skill: BuiltinSkillDetail }
    expect(body.skill.text).toBe(SHIPPED)
    expect(body.skill.baseText).toBe(SHIPPED)
  })

  it('404s an id it does not list', async () => {
    const h = await harness()
    const res = await fetch(`${h.base}/skills/builtin/waw-other`)
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ code: 'unknown_skill' })
  })

  it('refuses a non-loopback peer for reads as well as writes', async () => {
    const h = await harness({ loopback: false })
    expect((await fetch(`${h.base}/skills/builtin`)).status).toBe(403)
    expect((await post(h.base, '/skills/builtin/waw-tools', { text: 'x' })).status).toBe(403)
  })
})

describe('POST /skills/builtin/:id', () => {
  it('saves the text and returns the new row', async () => {
    const h = await harness()
    const edited = '---\nname: waw-tools\ndescription: my description\n---\n\nMy body.\n'
    const res = await post(h.base, '/skills/builtin/waw-tools', { text: edited })
    expect(res.status).toBe(200)
    expect(h.saved).toEqual([{ id: 'waw-tools', text: edited }])
    const body = (await res.json()) as { skill: BuiltinSkillDetail }
    expect(body.skill).toMatchObject({ edited: true, text: edited, description: 'my description' })
  })

  it('treats empty text as restore', async () => {
    const h = await harness()
    const res = await post(h.base, '/skills/builtin/waw-tools', { text: '' })
    expect(res.status).toBe(200)
    expect(h.saved).toEqual([{ id: 'waw-tools', text: '' }])
    expect(((await res.json()) as { skill: BuiltinSkillDetail }).skill.edited).toBe(false)
  })

  it('restores through the explicit route, without a body', async () => {
    const h = await harness()
    const res = await post(h.base, '/skills/builtin/waw-tools/restore')
    expect(res.status).toBe(200)
    expect(h.saved).toEqual([{ id: 'waw-tools', text: '' }])
  })

  it('needs text', async () => {
    const h = await harness()
    expect((await post(h.base, '/skills/builtin/waw-tools', { text: 3 })).status).toBe(400)
  })

  it('refuses an id it does not list before writing anything', async () => {
    const h = await harness()
    const res = await post(h.base, '/skills/builtin/nope', { text: 'x' })
    expect(res.status).toBe(404)
    expect(h.saved).toEqual([])
  })

  it('answers the size ceiling with 413', async () => {
    const h = await harness({
      save: async () => {
        throw new SkillEditTooLarge(300 * 1024)
      },
    })
    const res = await post(h.base, '/skills/builtin/waw-tools', { text: 'x' })
    expect(res.status).toBe(413)
    expect(await res.json()).toMatchObject({ code: 'too_large' })
  })

  it('answers a write failure with 500 and keeps the message', async () => {
    const h = await harness({
      save: async () => {
        throw new Error('EACCES')
      },
    })
    const res = await post(h.base, '/skills/builtin/waw-tools', { text: 'x' })
    expect(res.status).toBe(500)
    expect(await res.json()).toMatchObject({ code: 'write_failed', message: '保存失败：EACCES' })
  })
})

describe('POST /skills/builtin/polish', () => {
  it('refuses instead of echoing when no key is configured', async () => {
    const h = await harness()
    const res = await post(h.base, '/skills/builtin/polish', { id: 'waw-tools', text: SHIPPED })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'no_api_key' })
  })

  it('returns the body with the draft frontmatter re-attached', async () => {
    const fake = fakeProvider('```\n# Tools\n\nPolished body.\n```')
    const h = await harness({ provider: () => ({ ok: true, provider: fake.provider }) })
    const res = await post(h.base, '/skills/builtin/polish', { id: 'waw-tools', text: SHIPPED })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ok: true,
      id: 'waw-tools',
      text: '---\nname: waw-tools\ndescription: shipped description\n---\n# Tools\n\nPolished body.\n',
      truncated: false,
      hasFrontmatter: true,
      strippedFrontmatter: false,
    })
    expect(fake.calls).toHaveLength(1)
  })

  it('works without an id (a body the panel has not linked to a book)', async () => {
    const fake = fakeProvider('# Body\n')
    const h = await harness({ provider: () => ({ ok: true, provider: fake.provider }) })
    const res = await post(h.base, '/skills/builtin/polish', { text: '# Old\n' })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { text: string }).text).toBe('# Body\n')
  })

  it('404s an unknown id', async () => {
    const fake = fakeProvider('# Body\n')
    const h = await harness({ provider: () => ({ ok: true, provider: fake.provider }) })
    expect((await post(h.base, '/skills/builtin/polish', { id: 'nope', text: 'x' })).status).toBe(
      404,
    )
  })

  it('needs a draft', async () => {
    const h = await harness({
      provider: () => ({ ok: true, provider: fakeProvider('# x').provider }),
    })
    expect((await post(h.base, '/skills/builtin/polish', { text: '   ' })).status).toBe(400)
  })

  it('refuses a draft with no body before calling the provider', async () => {
    const fake = fakeProvider('# x\n')
    const h = await harness({ provider: () => ({ ok: true, provider: fake.provider }) })
    const res = await post(h.base, '/skills/builtin/polish', {
      id: 'waw-tools',
      text: '---\nname: waw-tools\n---\n',
    })
    expect(res.status).toBe(400)
    expect(fake.calls).toHaveLength(0)
  })

  it('prefers a refusal over a made-up book when the provider fails', async () => {
    const fake = fakeProvider(new Error('upstream 500'))
    const h = await harness({ provider: () => ({ ok: true, provider: fake.provider }) })
    const res = await post(h.base, '/skills/builtin/polish', { id: 'waw-tools', text: SHIPPED })
    expect(res.status).toBe(502)
    expect(await res.json()).toMatchObject({ code: 'provider_failed' })
  })

  it('times out instead of hanging the panel', async () => {
    const provider: PolishProvider = {
      async *stream(_messages, signal) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 500)
          signal.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(new Error('aborted'))
          })
        })
        yield { type: 'text', text: 'never' }
      },
    }
    const h = await harness({ provider: () => ({ ok: true, provider }), timeoutMs: 20 })
    const res = await post(h.base, '/skills/builtin/polish', { id: 'waw-tools', text: SHIPPED })
    expect(res.status).toBe(504)
  })
})
