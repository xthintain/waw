import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveOcrMaxTokens } from '../src/business/ocr/ocr-max-tokens'
import { buildOcrChatCompletionBody, summarizeOcrRequest } from '../src/business/ocr/ocr-client'
import { loadOcrSettings } from '../src/business/ocr/ocr-settings'
import { OcrConversationStore } from '../src/business/ocr/ocr-conversation-store'
import {
  enrichInputForLlm,
  formatImageOcrBlock,
  toUserLlmMessage,
} from '../src/business/ocr/enrich-input-for-llm'
import { findLocalUploadByAttachmentId } from '../src/business/ocr/materialize-attachment-image'
import { createReadImageHandler } from '../src/business/tools/builtin/read-image.tool'
import { registerBuiltinTools, ToolRegistry, BUILTIN_PLUGIN_ID } from '../src/business/tools'
import { WorkspaceSettingsService } from '../src/business/settings/workspace-settings.service'
import { LlmHubService, OCR_HUB_CATEGORY } from '../src/business/llm-hub/llm-hub.service'
import type { AgentConfig } from '../src/config/config'

describe('resolveOcrMaxTokens', () => {
  it('从模型名解析 64k / 128k 上下文', () => {
    expect(resolveOcrMaxTokens('qwen35-a3b-64k')).toBe(65536)
    expect(resolveOcrMaxTokens('qwen35-a3b-128k')).toBe(131072)
  })
})

describe('buildOcrChatCompletionBody', () => {
  it('固定关 thinking，max_tokens=上下文，单轮 messages', () => {
    const body = buildOcrChatCompletionBody({
      model: 'qwen35-a3b-128k',
      dataUrl: 'data:image/png;base64,aaa',
      prompt: 'OCR please',
      maxTokensFallback: 65536,
    })
    expect(body.max_tokens).toBe(131072)
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false })
    expect(body.messages).toHaveLength(1)
    expect(JSON.stringify(summarizeOcrRequest(body))).not.toContain('base64')
  })
})

describe('loadOcrSettings', () => {
  it('缺 key 时报错', () => {
    expect(loadOcrSettings({})).toEqual({ error: 'OCR_API_KEY is required' })
  })
})

describe('OcrConversationStore TTL', () => {
  let dir: string
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('过期后 purge', () => {
    dir = mkdtempSync(join(tmpdir(), 'waw-ocr-'))
    const store = new OcrConversationStore(join(dir, 'c.sqlite'))
    const t0 = 1_700_000_000_000
    const row = store.insert({
      model: 'qwen35-a3b-64k',
      imagePath: '/tmp/a.png',
      prompt: 'p',
      requestSummary: { model: 'qwen35-a3b-64k' },
      responseText: 'hello',
      ttlSeconds: 30 * 60,
      nowMs: t0,
    })
    expect(store.get(row.id, t0 + 1000)?.responseText).toBe('hello')
    expect(store.get(row.id, t0 + 30 * 60 * 1000 + 1)).toBeNull()
    store.close()
  })
})

describe('formatImageOcrBlock / enrichInputForLlm', () => {
  it('正文与 OCR 块分离', async () => {
    const out = await enrichInputForLlm({
      input: '请看这张图',
      attachments: [
        {
          id: 'att-1',
          filename: 'shot.png',
          contentType: 'image/png',
          size: 12,
        },
      ],
      materialize: async () => ({ path: '/tmp/x.png', cleanup: () => undefined }),
      ocrFile: async () => ({ ok: true, text: 'HELLO OCR' }),
    })
    expect(out.text.startsWith('请看这张图')).toBe(true)
    expect(out.text).toContain('<waw:image_ocr')
    expect(out.text).toContain('HELLO OCR')
    expect(out.text).toContain('</waw:image_ocr>')
    // 正文行不与 OCR 同行
    expect(out.text.split('\n\n')[0]).toBe('请看这张图')
    expect(out.imageParts).toBeUndefined()
  })

  it('非图片只列元数据，不 OCR', async () => {
    const out = await enrichInputForLlm({
      input: '附件',
      attachments: [
        {
          id: 'doc-1',
          filename: 'a.pdf',
          contentType: 'application/pdf',
          size: 9,
        },
      ],
    })
    expect(out.text).toContain('[用户附件]')
    expect(out.text).toContain('a.pdf')
    expect(out.text).not.toContain('<waw:image_ocr')
  })

  it('ocrEnabled=false 不跑 OCR，产出 vLLM image_url', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-img-'))
    const file = join(dir, 'a.png')
    writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    let ocrCalled = false
    const out = await enrichInputForLlm({
      input: '看图',
      ocrEnabled: false,
      attachments: [{ id: 'att-1', filename: 'a.png', contentType: 'image/png', size: 4 }],
      materialize: async () => ({ path: file, cleanup: () => undefined }),
      ocrFile: async () => {
        ocrCalled = true
        return { ok: true, text: 'SHOULD NOT' }
      },
    })
    expect(ocrCalled).toBe(false)
    expect(out.text).toBe('看图')
    expect(out.text).not.toContain('SHOULD NOT')
    expect(out.imageParts?.[0]?.type).toBe('image_url')
    expect(out.imageParts?.[0]?.image_url.url.startsWith('data:image/png;base64,')).toBe(true)
    const msg = toUserLlmMessage(out)
    expect(Array.isArray(msg.content)).toBe(true)
    if (Array.isArray(msg.content)) {
      expect(msg.content.some((p) => p.type === 'image_url')).toBe(true)
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('formatImageOcrBlock 属性用 JSON 转义', () => {
    const b = formatImageOcrBlock({
      filename: 'a"b.png',
      attachmentId: 'id1',
      body: 'x',
    })
    expect(b).toContain('filename="a\\"b.png"')
  })
})

describe('findLocalUploadByAttachmentId', () => {
  let dir: string
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('按 id 找到 uploads 文件', () => {
    dir = mkdtempSync(join(tmpdir(), 'waw-up-'))
    const target = join(dir, 'u', 'user1', 'att99', 'photo.png')
    mkdirSync(join(dir, 'u', 'user1', 'att99'), { recursive: true })
    writeFileSync(target, 'png')
    expect(findLocalUploadByAttachmentId('att99', [dir])).toBe(target)
  })
})

describe('hub binding', () => {
  it('read_image 挂在 hub:builtin', () => {
    const registry = new ToolRegistry()
    const dir = mkdtempSync(join(tmpdir(), 'waw-hub-'))
    const settingsPath = join(dir, 'workspace-settings.json')
    const prevPath = process.env.WORKSPACE_SETTINGS_PATH
    const prevRoot = process.env.WORKSPACE_ROOT
    process.env.WORKSPACE_SETTINGS_PATH = settingsPath
    process.env.WORKSPACE_ROOT = dir
    writeFileSync(settingsPath, JSON.stringify({ workspaceRoot: dir }))
    try {
      const settings = new WorkspaceSettingsService()
      registerBuiltinTools(registry, settings)
      const def = registry.get('workspace::read_image')?.definition
      expect(def?.pluginId).toBe(BUILTIN_PLUGIN_ID)
      expect(def?.source).toBe('builtin')
      expect(
        registry.listByPluginId(BUILTIN_PLUGIN_ID).some((t) => t.name === 'workspace::read_image'),
      ).toBe(true)
    } finally {
      if (prevPath === undefined) delete process.env.WORKSPACE_SETTINGS_PATH
      else process.env.WORKSPACE_SETTINGS_PATH = prevPath
      if (prevRoot === undefined) delete process.env.WORKSPACE_ROOT
      else process.env.WORKSPACE_ROOT = prevRoot
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('OCR_* 种子进 LLM Hub category=ocr', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-llm-ocr-'))
    const storePath = join(dir, 'llm-hub.json')
    const prevStore = process.env.LLM_HUB_STORE_PATH
    const prevKey = process.env.OCR_API_KEY
    const prevModel = process.env.OCR_MODEL
    const prevDb = process.env.DATABASE_URL
    process.env.LLM_HUB_STORE_PATH = storePath
    delete process.env.DATABASE_URL
    process.env.OCR_API_KEY = 'ic_test_hub'
    process.env.OCR_MODEL = 'qwen35-a3b-64k'
    try {
      const hub = new LlmHubService({
        llmApiKey: '',
        llmBaseUrl: undefined,
        llmDefaultModel: 'gpt-4o-mini',
        llmTemperature: 0.2,
      } as AgentConfig)
      const bound = await hub.ensureOcrBoundFromEnv()
      expect(bound?.hubModelId).toBeTruthy()
      const snap = await hub.snapshot()
      const provider = snap.providers.find((p) => p.category === OCR_HUB_CATEGORY)
      expect(provider).toBeTruthy()
      expect(
        snap.models.some((m) => m.id === bound!.hubModelId && m.modelId === 'qwen35-a3b-64k'),
      ).toBe(true)
    } finally {
      if (prevStore === undefined) delete process.env.LLM_HUB_STORE_PATH
      else process.env.LLM_HUB_STORE_PATH = prevStore
      if (prevKey === undefined) delete process.env.OCR_API_KEY
      else process.env.OCR_API_KEY = prevKey
      if (prevModel === undefined) delete process.env.OCR_MODEL
      else process.env.OCR_MODEL = prevModel
      if (prevDb === undefined) delete process.env.DATABASE_URL
      else process.env.DATABASE_URL = prevDb
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('read_image tool', () => {
  let dir: string
  let settingsPath: string
  let prevPath: string | undefined
  let prevRoot: string | undefined

  afterEach(() => {
    if (prevPath === undefined) delete process.env.WORKSPACE_SETTINGS_PATH
    else process.env.WORKSPACE_SETTINGS_PATH = prevPath
    if (prevRoot === undefined) delete process.env.WORKSPACE_ROOT
    else process.env.WORKSPACE_ROOT = prevRoot
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('本机图片成功', async () => {
    dir = mkdtempSync(join(tmpdir(), 'waw-ri-'))
    settingsPath = join(dir, 'workspace-settings.json')
    prevPath = process.env.WORKSPACE_SETTINGS_PATH
    prevRoot = process.env.WORKSPACE_ROOT
    process.env.WORKSPACE_SETTINGS_PATH = settingsPath
    process.env.WORKSPACE_ROOT = dir
    writeFileSync(settingsPath, JSON.stringify({ workspaceRoot: dir }))
    mkdirSync(join(dir, 'imgs'), { recursive: true })
    writeFileSync(join(dir, 'imgs', 'a.png'), Buffer.from('fake'))

    const settings = new WorkspaceSettingsService()
    const handler = createReadImageHandler({
      settings,
      runOcr: async ({ imagePath }) => ({
        ok: true,
        text: 'LINE-1',
        conversationId: 'c1',
        expiresAt: Date.now() + 1000,
        model: 'qwen35-a3b-64k',
        maxTokens: 65536,
        usage: {},
        path: imagePath,
      }),
    })

    const result = await handler(
      { path: 'imgs/a.png' },
      { requestId: 'r1', signal: new AbortController().signal, sessionId: 's1' },
    )
    expect(result.isError).toBeFalsy()
    const text = result.content[0] && 'text' in result.content[0] ? result.content[0].text : ''
    const parsed = JSON.parse(text) as { text: string; thinkingDisabled: boolean }
    expect(parsed.text).toBe('LINE-1')
    expect(parsed.thinkingDisabled).toBe(true)
  })

  it('OCR 关闭时不跑 OCR，工具结果只有 path', async () => {
    dir = mkdtempSync(join(tmpdir(), 'waw-ri-'))
    settingsPath = join(dir, 'workspace-settings.json')
    prevPath = process.env.WORKSPACE_SETTINGS_PATH
    prevRoot = process.env.WORKSPACE_ROOT
    process.env.WORKSPACE_SETTINGS_PATH = settingsPath
    process.env.WORKSPACE_ROOT = dir
    writeFileSync(settingsPath, JSON.stringify({ workspaceRoot: dir }))
    mkdirSync(join(dir, 'imgs'), { recursive: true })
    writeFileSync(join(dir, 'imgs', 'a.png'), Buffer.from('fake'))

    const settings = new WorkspaceSettingsService()
    let ocrCalled = false
    const handler = createReadImageHandler({
      settings,
      runOcr: async ({ imagePath }) => {
        ocrCalled = true
        return {
          ok: true,
          text: 'SHOULD NOT',
          conversationId: 'c1',
          expiresAt: Date.now() + 1000,
          model: 'ocr',
          maxTokens: 1,
          usage: {},
          path: imagePath,
        }
      },
    })
    const result = await handler(
      { path: 'imgs/a.png' },
      {
        requestId: 'r1',
        signal: new AbortController().signal,
        sessionId: 's1',
        toolSurface: {
          advertise: () => [],
          isAdvertised: () => true,
          isDisabled: (name: string) => name === 'workspace::read_image',
          disable: () => undefined,
          enable: () => [],
          enableAll: () => [],
          statusSnapshot: () => ({
            disabled: ['workspace::read_image'],
            advertised: [],
            builtins: [],
          }),
          detailFor: () => null,
          toOpenAiTools: () => [],
          searchBriefs: () => [],
        },
      },
    )
    expect(ocrCalled).toBe(false)
    expect(result.isError).toBeFalsy()
    const text = result.content[0] && 'text' in result.content[0] ? result.content[0].text : ''
    const parsed = JSON.parse(text) as {
      path: string
      text?: string
      mode?: string
      thinkingDisabled?: boolean
    }
    expect(parsed.path).toContain('a.png')
    expect(parsed.text).toBeUndefined()
    expect(parsed.mode).toBeUndefined()
    expect(parsed.thinkingDisabled).toBeUndefined()
  })

  it('路径越界时报错', async () => {
    dir = mkdtempSync(join(tmpdir(), 'waw-ri-'))
    settingsPath = join(dir, 'workspace-settings.json')
    prevPath = process.env.WORKSPACE_SETTINGS_PATH
    prevRoot = process.env.WORKSPACE_ROOT
    process.env.WORKSPACE_SETTINGS_PATH = settingsPath
    process.env.WORKSPACE_ROOT = dir
    writeFileSync(settingsPath, JSON.stringify({ workspaceRoot: dir }))
    const settings = new WorkspaceSettingsService()
    const handler = createReadImageHandler({ settings })
    const result = await handler(
      { path: '/etc/passwd' },
      { requestId: 'r1', signal: new AbortController().signal },
    )
    expect(result.isError).toBe(true)
  })
})
