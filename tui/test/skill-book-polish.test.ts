/**
 * Polishing a skill book with the default model.
 *
 * Two contracts matter more than the prose: only the BODY is sent, and the
 * draft's frontmatter is re-attached byte-for-byte — a polish that silently
 * rewrote `description` would change what the prompt index injects while the
 * user was looking at a body edit.
 */
import { describe, expect, it } from 'vitest'
import type { LlmStreamItem } from '@waw/llm-compat'
import {
  buildSkillPolishPrompt,
  cleanPolishedBody,
  MAX_SKILL_BODY_CHARS,
  MAX_SKILL_INPUT_CHARS,
  polishSkillBook,
  splitSkillDocument,
} from '../src/agent/skill-book-polish.js'

const DOC = [
  '---',
  'name: demo',
  'description: shipped description',
  '---',
  '',
  '# Demo',
  '',
  'Body one.',
  '',
].join('\n')

function fakeProvider(answer: string | (() => string)) {
  const seen: { prompt: string; system?: string }[] = []
  const provider = {
    async *stream(
      messages: { content: string }[],
      _signal: AbortSignal,
      _tools?: undefined,
      opts?: { systemPrompt?: string },
    ): AsyncIterable<LlmStreamItem> {
      seen.push({
        prompt: messages.map((m) => m.content).join('\n'),
        ...(opts?.systemPrompt ? { system: opts.systemPrompt } : {}),
      })
      const text = typeof answer === 'function' ? answer() : answer
      yield { type: 'text', text } as LlmStreamItem
    },
  }
  return { provider, seen }
}

describe('splitSkillDocument', () => {
  it('keeps the frontmatter as written', () => {
    const doc = splitSkillDocument(DOC)
    expect(doc.frontmatter).toBe('---\nname: demo\ndescription: shipped description\n---\n')
    expect(doc.body).toBe('\n# Demo\n\nBody one.\n')
  })

  it('reports no frontmatter rather than inventing one', () => {
    expect(splitSkillDocument('# Body\n')).toEqual({ frontmatter: '', body: '# Body\n' })
  })

  it('round-trips', () => {
    const doc = splitSkillDocument(DOC)
    expect(`${doc.frontmatter}${doc.body}`).toBe(DOC)
  })
})

describe('buildSkillPolishPrompt', () => {
  it('sends the body only, with the identity as fixed facts', () => {
    const prompt = buildSkillPolishPrompt({
      id: 'demo',
      name: 'Demo',
      description: 'shipped description',
      text: DOC,
    })
    expect(prompt).toContain('skill id：demo')
    expect(prompt).toContain('简介（事实，不可改动）：shipped description')
    expect(prompt).toContain('# Demo')
    expect(prompt).not.toContain('name: demo')
    expect(prompt).not.toContain('---')
  })
})

describe('cleanPolishedBody', () => {
  it('drops a re-echoed frontmatter and a wrapper fence', () => {
    expect(
      cleanPolishedBody(`---\nname: x\ndescription: y\n---\n\n\`\`\`markdown\n# Body\n\`\`\`\n`),
    ).toEqual({ body: '# Body', truncated: false })
  })

  it('keeps a fence that is part of the content', () => {
    const raw = '# Body\n\n```sh\npnpm test\n```\n'
    expect(cleanPolishedBody(raw).body).toBe('# Body\n\n```sh\npnpm test\n```')
  })

  it('normalises CRLF', () => {
    expect(cleanPolishedBody('# A\r\n\r\nB\r\n').body).toBe('# A\n\nB')
  })

  it('truncates on a paragraph boundary', () => {
    const para = 'x'.repeat(1_000)
    const raw = Array.from({ length: 100 }, () => para).join('\n\n')
    const out = cleanPolishedBody(raw)
    expect(out.truncated).toBe(true)
    expect(out.body.length).toBeLessThanOrEqual(MAX_SKILL_BODY_CHARS)
    expect(out.body.endsWith('x')).toBe(true)
  })
})

describe('polishSkillBook', () => {
  it('re-attaches the frontmatter byte-for-byte and returns one document', async () => {
    const { provider, seen } = fakeProvider('# Demo\n\nBody, polished.\n')
    const res = await polishSkillBook(
      provider,
      { id: 'demo', name: 'Demo', description: 'd', text: DOC },
      new AbortController().signal,
    )

    expect(res).toEqual({
      text: '---\nname: demo\ndescription: shipped description\n---\n# Demo\n\nBody, polished.\n',
      truncated: false,
      hasFrontmatter: true,
      strippedFrontmatter: false,
    })
    expect(seen[0]!.prompt).not.toContain('description: shipped description')
    expect(seen[0]!.system).toContain('skill')
  })

  it('does not invent frontmatter for a body-only draft', async () => {
    const { provider } = fakeProvider('# Body\n')
    const res = await polishSkillBook(
      provider,
      { id: 'demo', name: 'Demo', text: '# Old body\n' },
      new AbortController().signal,
    )
    expect(res.hasFrontmatter).toBe(false)
    expect(res.text).toBe('# Body\n')
  })

  it('reports a dropped echoed frontmatter', async () => {
    const { provider } = fakeProvider('---\nname: other\n---\n\n# Body\n')
    const res = await polishSkillBook(
      provider,
      { id: 'demo', name: 'Demo', text: DOC },
      new AbortController().signal,
    )
    expect(res.strippedFrontmatter).toBe(true)
    expect(res.text).toContain('name: demo')
    expect(res.text).not.toContain('name: other')
  })

  it('throws on an empty answer instead of erasing the draft', async () => {
    const { provider } = fakeProvider('   ')
    await expect(
      polishSkillBook(
        provider,
        { id: 'demo', name: 'Demo', text: DOC },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/没有返回内容/)
  })

  it('refuses a body over the input ceiling before calling the model', async () => {
    const { provider, seen } = fakeProvider('# x\n')
    await expect(
      polishSkillBook(
        provider,
        {
          id: 'demo',
          name: 'Demo',
          text: `---\nname: demo\n---\n${'x'.repeat(MAX_SKILL_INPUT_CHARS + 1)}`,
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/过长/)
    expect(seen).toHaveLength(0)
  })

  it('refuses a draft with no body', async () => {
    const { provider } = fakeProvider('# x\n')
    await expect(
      polishSkillBook(
        provider,
        { id: 'demo', name: 'Demo', text: '---\nname: demo\n---\n' },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/正文为空/)
  })
})
