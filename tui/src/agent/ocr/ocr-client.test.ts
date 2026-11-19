/**
 * The OCR request and its parser.
 *
 * Two properties here were learned from real providers and are the reason this
 * file exists rather than calling `fetch` inline: `enable_thinking: false` must
 * be on the wire (a provider that defaults it on spends the whole budget on
 * reasoning and returns no text), and the reply's two content shapes must both
 * parse.
 */
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { callOcr, imageDataUrl, sniffImageMime } from './ocr-client.js'
import { loadOcrSettings, type OcrSettings } from './ocr-settings.js'

const settings: OcrSettings = {
  apiKey: 'k',
  baseUrl: 'https://example.test/v1',
  model: 'ocr-model',
  timeoutMs: 5_000,
  maxTokensFallback: 1024,
  defaultPrompt: 'extract',
}

/** A 1x1 PNG, so the data URL is real rather than a fake string. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
)

async function pngFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'waw-ocr-'))
  const path = join(dir, 'shot.png')
  await writeFile(path, PNG)
  return path
}

function respond(payload: unknown, status = 200) {
  return vi.fn(
    async () =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
  ) as unknown as typeof fetch
}

describe('sniffImageMime', () => {
  it('reads the type from the bytes, so a renamed file cannot lie', () => {
    expect(sniffImageMime(PNG)).toBe('image/png')
    expect(sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0x00]))).toBe('image/jpeg')
    expect(sniffImageMime(Buffer.from('not an image'))).toBeNull()
  })
})

describe('imageDataUrl', () => {
  it('produces a data URL whose mime comes from the file', async () => {
    const url = await imageDataUrl(await pngFile())
    expect(url.startsWith('data:image/png;base64,')).toBe(true)
  })

  it('refuses a file that is not an image at all', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'waw-ocr-'))
    const path = join(dir, 'notes.txt')
    await writeFile(path, 'hello')
    await expect(imageDataUrl(path)).rejects.toThrow(/not a recognizable image/)
  })
})

describe('callOcr', () => {
  it('sends one turn with thinking off, and parses a string reply', async () => {
    const fetchImpl = respond({
      choices: [{ message: { content: '  第一行\n第二行  ' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 11, total_tokens: 21 },
    })
    const result = await callOcr({
      settings,
      imagePath: await pngFile(),
      prompt: 'extract',
      model: 'ocr-model',
      fetchImpl,
    })

    expect(result.text).toBe('第一行\n第二行')
    expect(result.finishReason).toBe('stop')
    expect(result.usage).toEqual({ promptTokens: 11, totalTokens: 21 })

    const [url, init] = (fetchImpl as unknown as { mock: { calls: unknown[][] } }).mock
      .calls[0] as [string, RequestInit]
    expect(url).toBe('https://example.test/v1/chat/completions')
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    expect(body).toMatchObject({
      model: 'ocr-model',
      temperature: 0,
      max_tokens: 1024,
      chat_template_kwargs: { enable_thinking: false },
    })
    const content = (body.messages as Array<{ content: Array<Record<string, unknown>> }>)[0]!
      .content
    expect(content[0]).toMatchObject({ type: 'text', text: 'extract' })
    expect(content[1]).toMatchObject({ type: 'image_url' })
  })

  it('parses a parts-array reply, which some providers return under the same label', async () => {
    const fetchImpl = respond({
      choices: [
        {
          message: {
            content: [
              { type: 'text', text: 'A' },
              { type: 'text', text: 'B' },
            ],
          },
        },
      ],
    })
    const result = await callOcr({
      settings,
      imagePath: await pngFile(),
      prompt: 'extract',
      model: 'ocr-model',
      fetchImpl,
    })
    expect(result.text).toBe('A\nB')
  })

  it('flags a provider that reasoned anyway', async () => {
    const fetchImpl = respond({ choices: [{ message: { content: 'x', reasoning: '...' } }] })
    const result = await callOcr({
      settings,
      imagePath: await pngFile(),
      prompt: 'extract',
      model: 'ocr-model',
      fetchImpl,
    })
    expect(result.warning).toContain('enable_thinking=false')
  })

  it('reports an HTTP failure with the body, not just the status', async () => {
    const fetchImpl = respond({ error: 'bad key' }, 401)
    await expect(
      callOcr({ settings, imagePath: await pngFile(), prompt: 'p', model: 'm', fetchImpl }),
    ).rejects.toThrow(/HTTP 401/)
  })

  it('rejects a reply with no choices instead of returning empty text', async () => {
    const fetchImpl = respond({})
    await expect(
      callOcr({ settings, imagePath: await pngFile(), prompt: 'p', model: 'm', fetchImpl }),
    ).rejects.toThrow(/missing choices/)
  })
})

describe('loadOcrSettings', () => {
  it('treats a missing key as a normal state, with an instruction', () => {
    const loaded = loadOcrSettings({} as NodeJS.ProcessEnv)
    expect('error' in loaded && loaded.error).toContain('OCR_API_KEY')
  })

  it('defaults the endpoint and model when only the key is given', () => {
    const loaded = loadOcrSettings({ OCR_API_KEY: 'k' } as NodeJS.ProcessEnv)
    expect(loaded).toMatchObject({ apiKey: 'k', model: 'qwen35-a3b-64k' })
    if ('error' in loaded) throw new Error(loaded.error)
    expect(loaded.baseUrl.endsWith('/v1')).toBe(true)
  })

  it('refuses a nonsense timeout rather than defaulting silently', () => {
    const loaded = loadOcrSettings({ OCR_API_KEY: 'k', OCR_TIMEOUT_MS: '-5' } as NodeJS.ProcessEnv)
    expect('error' in loaded).toBe(true)
  })
})
