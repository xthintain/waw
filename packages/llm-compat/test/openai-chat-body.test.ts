import { describe, expect, it } from 'vitest'
import {
  inferToolChoice,
  looksLikeExecutionTurn,
  prepareOpenAiTools,
  prepareStrictOpenAiTools,
} from '../src/tool-choice'
import { buildOpenAiChatRequestBody } from '../src/wire/openai-chat'
import type { LlmOpenAiTool } from '../src/types'

const sampleTool: LlmOpenAiTool = {
  type: 'function',
  function: {
    name: 'shell_exec',
    description: 'run a command',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string' },
      },
      required: ['command'],
    },
  },
}

describe('looksLikeExecutionTurn / inferToolChoice', () => {
  it('闲聊不算执行', () => {
    expect(looksLikeExecutionTurn('你好')).toBe(false)
    expect(looksLikeExecutionTurn('什么是 REST？')).toBe(false)
  })

  it('执行类命中', () => {
    expect(looksLikeExecutionTurn('帮我跑一下 npm test')).toBe(true)
    expect(looksLikeExecutionTurn('在终端执行 ls')).toBe(true)
    expect(looksLikeExecutionTurn('```bash\nnpm install\n```')).toBe(true)
    expect(looksLikeExecutionTurn('/plan 搭骨架')).toBe(true)
  })

  it('tool 回喂 → auto；执行用户句 → required', () => {
    expect(inferToolChoice([{ role: 'user', content: '你好' }], [sampleTool])).toBe('auto')
    expect(inferToolChoice([{ role: 'user', content: '帮我执行 npm test' }], [sampleTool])).toBe(
      'required',
    )
    expect(
      inferToolChoice(
        [
          { role: 'user', content: '跑一下' },
          {
            role: 'assistant',
            tool_calls: [
              {
                id: '1',
                function: { name: 'shell_exec', arguments: '{"command":"npm test"}' },
              },
            ],
          },
          { role: 'tool', tool_call_id: '1', content: 'ok' },
        ],
        [sampleTool],
      ),
    ).toBe('auto')
  })
})

describe('prepareStrictOpenAiTools', () => {
  it('补 strict 与 additionalProperties:false', () => {
    const out = prepareStrictOpenAiTools([sampleTool])
    expect(out[0].function.strict).toBe(true)
    expect(out[0].function.parameters.additionalProperties).toBe(false)
    expect(sampleTool.function.parameters).not.toHaveProperty('additionalProperties')
  })

  it('strict:false 保持原 parameters、不写 function.strict', () => {
    const out = prepareOpenAiTools([sampleTool], { strict: false })
    expect(out[0].function.strict).toBeUndefined()
    expect(out[0].function.parameters).toEqual(sampleTool.function.parameters)
  })
})

describe('buildOpenAiChatRequestBody', () => {
  const base = {
    model: 'Qwen/Qwen3-32B',
    temperature: 0.2,
    messages: [{ role: 'user' as const, content: 'hi' }],
  }

  it('thinking 开：temperature=1 + top_p=0.95；关：0–0.2', () => {
    const on = buildOpenAiChatRequestBody({
      ...base,
      presetId: 'vllm',
      baseUrl: 'http://127.0.0.1:8000/v1',
      reasoningEffort: 'medium',
    })
    expect(on.temperature).toBe(1)
    expect(on.top_p).toBe(0.95)

    const off = buildOpenAiChatRequestBody({
      ...base,
      presetId: 'vllm',
      baseUrl: 'http://127.0.0.1:8000/v1',
      reasoningEffort: 'off',
      temperature: 0.7,
    })
    expect(off.temperature).toBe(0.2)
    expect(off).not.toHaveProperty('top_p')
  })

  it('未指定 effort 时不写采样字段', () => {
    for (const presetId of ['openai', 'sglang', 'vllm', 'deepseek', undefined]) {
      const body = buildOpenAiChatRequestBody({
        ...base,
        presetId,
        baseUrl: 'https://example.com/v1',
      })
      expect(body, `presetId=${presetId}`).not.toHaveProperty('temperature')
      expect(body).not.toHaveProperty('top_p')
      expect(body.model).toBe(base.model)
      expect(body.stream).toBe(true)
    }
  })

  it('回环网关不再被当成 sglang 吞掉 effort；显式方言决定字段形状', () => {
    const plain = buildOpenAiChatRequestBody({
      ...base,
      model: 'group/stable',
      baseUrl: 'http://127.0.0.1:3425',
      reasoningEffort: 'high',
    })
    expect(plain.reasoning_effort).toBe('high')
    expect(plain).not.toHaveProperty('chat_template_kwargs')

    const deepseek = buildOpenAiChatRequestBody({
      ...base,
      model: 'group/stable',
      baseUrl: 'http://127.0.0.1:3425',
      reasoningEffort: 'max',
      reasoningDialect: 'openai_chat_deepseek',
    })
    expect(deepseek.thinking).toEqual({ type: 'enabled' })
    expect(deepseek.reasoning_effort).toBe('max')
  })

  it('执行类用户句 → tool_choice required；自托管 vLLM 不发 strict', () => {
    const messages = [{ role: 'user' as const, content: '帮我跑一下 git status' }]
    const body = buildOpenAiChatRequestBody({
      model: 'deepseek-v4',
      messages,
      inferMessages: messages,
      tools: [sampleTool],
      presetId: 'vllm',
      baseUrl: 'http://127.0.0.1:8000/v1',
    })
    expect(body.tool_choice).toBe('required')
    const tools = body.tools as LlmOpenAiTool[]
    expect(tools[0].function.strict).toBeUndefined()
    expect(tools[0].function.parameters).not.toHaveProperty('additionalProperties')
  })

  it('闲聊 → auto，仍带 strict', () => {
    const messages = [{ role: 'user' as const, content: '你好' }]
    const body = buildOpenAiChatRequestBody({
      model: 'deepseek-v4',
      messages,
      inferMessages: messages,
      tools: [sampleTool],
    })
    expect(body.tool_choice).toBe('auto')
    const tools = body.tools as LlmOpenAiTool[]
    expect(tools[0].function.strict).toBe(true)
  })

  it('显式 toolChoice 覆盖推断', () => {
    const messages = [{ role: 'user' as const, content: '帮我执行命令' }]
    const body = buildOpenAiChatRequestBody({
      model: 'deepseek-v4',
      messages,
      inferMessages: messages,
      tools: [sampleTool],
      toolChoice: 'auto',
    })
    expect(body.tool_choice).toBe('auto')
  })

  it('user content 的 image_url 原样进 vLLM Chat Completions messages', () => {
    const dataUrl = 'data:image/png;base64,AAA'
    const body = buildOpenAiChatRequestBody({
      model: 'Qwen/Qwen2.5-VL',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: '看图' },
            { type: 'image_url', image_url: { url: dataUrl, detail: 'auto' } },
          ],
        },
      ],
    })
    const messages = body.messages as Array<{ role: string; content: unknown }>
    expect(messages[0]?.content).toEqual([
      { type: 'text', text: '看图' },
      { type: 'image_url', image_url: { url: dataUrl, detail: 'auto' } },
    ])
  })
})
