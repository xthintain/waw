/**
 * 排队请求里的附件。
 *
 * 这条链路的 bug 是「气泡里有缩略图、模型只收到文字，重载后连 chip 都没了」：
 * 队列只存 text，drain 时也只用 text 拼 prompt。这里钉住修好后的两件事——
 * 模型那一轮拿到 image_url 内容块，转写记录里的 user block 保留附件名。
 *
 * 单独一个文件而不是塞进 runner.test.ts：那份已经超过 1000 行的硬上限，
 * 新用例放这里可以按主题独立阅读。
 */
import { describe, expect, it } from 'vitest'
import type { LlmMessage } from '@waw/llm-compat'
import { runAgent } from './runner.js'
import { createEchoLlm } from './echo-llm.js'
import { ToolRegistry } from './tool-registry.js'
import { RunToolSurface } from './tool-surface.js'
import { ToolExecutor } from './tool-executor.js'
import { registerEchoTool } from './tools/echo.js'
import { registerAskHumanTool } from './tools/ask-human.js'
import { ActionQueue } from './action-queue.js'
import type { RunnerDeps } from './runner.js'
import type { StreamBlock, TurnSnapshot } from './types.js'

type UserBlock = Extract<StreamBlock, { kind: 'user' }>

function buildDeps(): RunnerDeps {
  const registry = new ToolRegistry()
  registerEchoTool(registry)
  registerAskHumanTool(registry)
  const surface = new RunToolSurface(registry)
  const executor = new ToolExecutor(registry, surface)
  return {
    llm: createEchoLlm(),
    executor,
    workspaceRoot: process.cwd(),
    systemPrompt: undefined,
    contextTokens: 128_000,
  }
}

const image = {
  id: 'a'.repeat(64),
  filename: 'shot.png',
  contentType: 'image/png',
  size: 70,
  path: '/tmp/shot.png',
}

describe('queued interjections with files', () => {
  it('hands the queued image to the model and keeps it on the transcript block', async () => {
    const deps = buildDeps()
    const queue = new ActionQueue()
    const snapshots: TurnSnapshot[] = []
    let injected = false
    deps.llm = {
      async *stream() {
        // Typed while the first turn streams, like a real interjection.
        if (!injected) {
          injected = true
          queue.push(
            '看这张图',
            [image],
            [
              { type: 'text', text: '看这张图' },
              { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
            ],
          )
        }
        yield { type: 'text' as const, text: 'ok' }
      },
    }

    const messages: LlmMessage[] = []
    for await (const _ of runAgent(
      {
        prompt: '你好',
        signal: new AbortController().signal,
        messages,
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
        actionQueue: queue,
        onProgress: (snap) => snapshots.push(snap),
      },
      deps,
    )) {
      // Events themselves are covered by runner.test.ts; here only the payloads.
    }

    // The model sees the image, not just the words.
    const withParts = messages.find((m) => m.role === 'user' && Array.isArray(m.content))
    const parts = Array.isArray(withParts?.content) ? withParts.content : []
    expect(parts.some((part) => part.type === 'image_url')).toBe(true)

    // The transcript keeps the chip, so a reload still shows what was sent.
    const queuedBlocks = snapshots
      .flatMap((snap) => snap.blocks)
      .filter((block): block is UserBlock => block.kind === 'user' && block.text === '看这张图')
    expect(queuedBlocks.length).toBeGreaterThan(0)
    const files = queuedBlocks[0]?.attachments
    expect(files?.map((file) => file.name)).toEqual(['shot.png'])
    expect(files?.[0]?.contentType).toBe('image/png')
  })
})
