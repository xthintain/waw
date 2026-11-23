import { describe, expect, it } from 'vitest'
import {
  applyReasoningDialect,
  applyReasoningToBody,
  inferReasoningDialect,
  mapDeepSeekEffort,
  REASONING_PARAM_MATRIX,
} from '../src/reasoning'

describe('inferReasoningDialect', () => {
  it('openai_chat 默认为官方方言', () => {
    expect(
      inferReasoningDialect({
        wireFormat: 'openai_chat',
        baseUrl: 'https://api.openai.com/v1',
        model: 'o3-mini',
      }),
    ).toBe('openai_chat')
  })

  it('deepseek 官方 host → openai_chat_deepseek（仅 host，不看模型名）', () => {
    expect(
      inferReasoningDialect({
        wireFormat: 'openai_chat',
        baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-v4-flash',
      }),
    ).toBe('openai_chat_deepseek')
    expect(
      inferReasoningDialect({
        wireFormat: 'openai_chat',
        baseUrl: 'https://api.siliconflow.cn/v1',
        model: 'deepseek-ai/DeepSeek-V3',
      }),
    ).toBe('openai_chat_deepseek')
  })

  it('局域网直连走 sglang；回环网关走 openai_chat（不再吞掉 reasoning_effort）', () => {
    expect(
      inferReasoningDialect({
        wireFormat: 'openai_chat',
        baseUrl: 'http://192.168.90.62:30000/v1',
        model: 'deepseek-ai/DeepSeek-V4-Flash-0731',
      }),
    ).toBe('openai_chat_sglang')
    expect(
      inferReasoningDialect({
        wireFormat: 'openai_chat',
        baseUrl: 'http://127.0.0.1:3425',
        model: 'group/stable',
      }),
    ).toBe('openai_chat')
    expect(
      inferReasoningDialect({
        wireFormat: 'openai_chat',
        baseUrl: 'http://localhost:4000/v1',
        model: 'deepseek-ai/DeepSeek-V3',
      }),
    ).toBe('openai_chat')
  })

  it('显式方言优先于推断，且只在同族 wire 下生效', () => {
    expect(
      inferReasoningDialect({
        wireFormat: 'openai_chat',
        baseUrl: 'http://127.0.0.1:3425',
        model: 'group/stable',
        dialect: 'openai_chat_deepseek',
      }),
    ).toBe('openai_chat_deepseek')
    expect(
      inferReasoningDialect({
        wireFormat: 'openai_chat',
        baseUrl: 'http://127.0.0.1:8000/v1',
        model: 'Qwen/Qwen3-8B',
        dialect: 'openai_chat_sglang',
      }),
    ).toBe('openai_chat_sglang')
    expect(
      inferReasoningDialect({
        wireFormat: 'openai_chat',
        baseUrl: 'https://api.openai.com/v1',
        model: 'o3-mini',
        dialect: 'auto',
      }),
    ).toBe('openai_chat')
    // 跨族取值被忽略：Anthropic 请求体不能写 OpenAI 字段。
    expect(
      inferReasoningDialect({
        wireFormat: 'anthropic_messages',
        baseUrl: 'https://api.anthropic.com',
        model: 'claude-sonnet-4',
        dialect: 'openai_chat',
      }),
    ).toBe('anthropic_claude')
  })

  it('presetId=sglang|vllm 即使公网 host 也走自托管方言', () => {
    expect(
      inferReasoningDialect({
        wireFormat: 'openai_chat',
        baseUrl: 'https://llm.example.com/v1',
        model: 'deepseek-ai/DeepSeek-V3',
        presetId: 'sglang',
      }),
    ).toBe('openai_chat_sglang')
    expect(
      inferReasoningDialect({
        wireFormat: 'openai_chat',
        baseUrl: 'https://llm.example.com/v1',
        model: 'Qwen/Qwen3-8B',
        presetId: 'vllm',
      }),
    ).toBe('openai_chat_sglang')
  })

  it('baseUrl 含 vllm 标识 → 自托管方言', () => {
    expect(
      inferReasoningDialect({
        wireFormat: 'openai_chat',
        baseUrl: 'https://gpu.example.com/vllm/v1',
        model: 'default',
      }),
    ).toBe('openai_chat_sglang')
  })

  it('仅模型名带 deepseek、公网未知 host → openai_chat（非官方 DeepSeek）', () => {
    expect(
      inferReasoningDialect({
        wireFormat: 'openai_chat',
        baseUrl: 'https://proxy.example.com/v1',
        model: 'deepseek-ai/DeepSeek-V3',
      }),
    ).toBe('openai_chat')
  })

  it('anthropic deepseek vs claude', () => {
    expect(
      inferReasoningDialect({
        wireFormat: 'anthropic_messages',
        baseUrl: 'https://api.deepseek.com/anthropic',
      }),
    ).toBe('anthropic_deepseek')
    expect(
      inferReasoningDialect({
        wireFormat: 'anthropic_messages',
        baseUrl: 'https://api.anthropic.com',
        model: 'claude-sonnet-4',
      }),
    ).toBe('anthropic_claude')
  })

  it('responses / gemini', () => {
    expect(inferReasoningDialect({ wireFormat: 'openai_responses' })).toBe('openai_responses')
    expect(inferReasoningDialect({ wireFormat: 'gemini_native' })).toBe('gemini_native')
  })
})

describe('applyReasoningToBody dialects', () => {
  it('openai_chat：仅 reasoning_effort，不写 thinking', () => {
    const body: Record<string, unknown> = {}
    applyReasoningToBody(
      { wireFormat: 'openai_chat', baseUrl: 'https://api.openai.com/v1', model: 'o3-mini' },
      body,
      'high',
    )
    expect(body).toEqual({ reasoning_effort: 'high' })
  })

  it('openai_chat_deepseek：thinking + reasoning_effort 映射', () => {
    const body: Record<string, unknown> = {}
    applyReasoningToBody(
      {
        wireFormat: 'openai_chat',
        baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-v4-flash',
      },
      body,
      'medium',
    )
    expect(body.thinking).toEqual({ type: 'enabled' })
    expect(body.reasoning_effort).toBe('high')
  })

  it('回环网关 + 显式 DeepSeek 方言：low|high|max 如实下发', () => {
    const ctx = {
      wireFormat: 'openai_chat' as const,
      baseUrl: 'http://127.0.0.1:3425',
      model: 'group/stable',
      dialect: 'openai_chat_deepseek' as const,
    }
    for (const [effort, wire] of [
      ['low', 'low'],
      ['medium', 'high'],
      ['high', 'high'],
      ['xhigh', 'max'],
      ['max', 'max'],
    ] as const) {
      const body: Record<string, unknown> = {}
      applyReasoningToBody(ctx, body, effort)
      expect(body.thinking).toEqual({ type: 'enabled' })
      expect(body.reasoning_effort).toBe(wire)
    }
  })

  it('openai_chat_deepseek off → thinking.disabled', () => {
    const body: Record<string, unknown> = {}
    applyReasoningToBody(
      { wireFormat: 'openai_chat', baseUrl: 'https://api.deepseek.com' },
      body,
      'off',
    )
    expect(body.thinking).toEqual({ type: 'disabled' })
  })

  it('openai_chat_sglang DeepSeek：只写 thinking，不写 enable_thinking', () => {
    const offBody: Record<string, unknown> = {}
    applyReasoningToBody(
      {
        wireFormat: 'openai_chat',
        baseUrl: 'http://192.168.90.62:30000/v1',
        model: 'deepseek-ai/DeepSeek-V4-Flash-0731',
      },
      offBody,
      'off',
    )
    expect(offBody.chat_template_kwargs).toEqual({ thinking: false })
    expect(offBody.thinking).toBeUndefined()
    expect(offBody.reasoning_effort).toBeUndefined()

    const onBody: Record<string, unknown> = {}
    applyReasoningToBody(
      {
        wireFormat: 'openai_chat',
        baseUrl: 'http://192.168.90.62:30000/v1',
        model: 'deepseek-ai/DeepSeek-V4-Flash-0731',
        presetId: 'sglang',
      },
      onBody,
      'high',
    )
    expect(onBody.chat_template_kwargs).toEqual({ thinking: true })
    expect(onBody.thinking).toBeUndefined()
  })

  it('openai_chat_sglang Qwen：只写 enable_thinking', () => {
    const body: Record<string, unknown> = {}
    applyReasoningToBody(
      {
        wireFormat: 'openai_chat',
        baseUrl: 'https://llm.corp.example/v1',
        model: 'Qwen/Qwen3-8B',
        presetId: 'vllm',
      },
      body,
      'medium',
    )
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: true })
    expect(body.reasoning_effort).toBeUndefined()
  })

  it('openai_responses：summary=auto', () => {
    const body: Record<string, unknown> = {}
    applyReasoningToBody('openai_responses', body, 'medium')
    expect(body.reasoning).toEqual({ effort: 'medium', summary: 'auto' })
  })

  it('anthropic_claude：budget_tokens 并删除 temperature', () => {
    const body: Record<string, unknown> = { temperature: 0.2 }
    applyReasoningToBody(
      { wireFormat: 'anthropic_messages', baseUrl: 'https://api.anthropic.com' },
      body,
      'medium',
    )
    expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: 8192 })
    expect(body.temperature).toBeUndefined()
    expect(body.output_config).toBeUndefined()
  })

  it('anthropic_claude xhigh 写入 output_config.effort', () => {
    const body: Record<string, unknown> = {}
    applyReasoningToBody(
      { wireFormat: 'anthropic_messages', baseUrl: 'https://api.anthropic.com' },
      body,
      'xhigh',
    )
    expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: 65536 })
    expect(body.output_config).toEqual({ effort: 'xhigh' })
  })

  it('anthropic_deepseek：output_config.effort + thinking', () => {
    const body: Record<string, unknown> = { temperature: 0.2 }
    applyReasoningToBody(
      {
        wireFormat: 'anthropic_messages',
        baseUrl: 'https://api.deepseek.com/anthropic',
        model: 'deepseek-v4-flash',
      },
      body,
      'medium',
    )
    expect(body.thinking).toMatchObject({ type: 'enabled' })
    expect(body.output_config).toEqual({ effort: 'high' })
  })

  it('gemini_native：thinkingConfig', () => {
    const body: Record<string, unknown> = {}
    applyReasoningDialect('gemini_native', body, 'high')
    expect(body.generationConfig).toEqual({
      thinkingConfig: {
        includeThoughts: true,
        thinkingLevel: 'high',
        thinkingBudget: 32768,
      },
    })
  })

  it('undefined effort 不修改 body', () => {
    const body: Record<string, unknown> = { a: 1 }
    applyReasoningToBody('openai_chat', body, undefined)
    expect(body).toEqual({ a: 1 })
  })

  it('mapDeepSeekEffort', () => {
    expect(mapDeepSeekEffort('off')).toBeNull()
    expect(mapDeepSeekEffort('none')).toBeNull()
    expect(mapDeepSeekEffort('minimal')).toBe('low')
    expect(mapDeepSeekEffort('low')).toBe('low')
    expect(mapDeepSeekEffort('medium')).toBe('high')
    expect(mapDeepSeekEffort('high')).toBe('high')
    // DeepSeek 最高档是 max；xhigh 向上取整
    expect(mapDeepSeekEffort('xhigh')).toBe('max')
    expect(mapDeepSeekEffort('max')).toBe('max')
  })

  it('openai_chat max 按模型下发或回落到 high', () => {
    const body56: Record<string, unknown> = {}
    applyReasoningToBody(
      { wireFormat: 'openai_chat', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.6' },
      body56,
      'max',
    )
    expect(body56.reasoning_effort).toBe('max')
    const bodyO3: Record<string, unknown> = {}
    applyReasoningToBody(
      { wireFormat: 'openai_chat', baseUrl: 'https://api.openai.com/v1', model: 'o3-mini' },
      bodyO3,
      'max',
    )
    expect(bodyO3.reasoning_effort).toBe('high')
  })

  it('grok-4.6 off 落到 low；xhigh 原样', () => {
    const offBody: Record<string, unknown> = {}
    applyReasoningToBody(
      { wireFormat: 'openai_chat', baseUrl: 'https://api.x.ai/v1', model: 'grok-4.6' },
      offBody,
      'off',
    )
    expect(offBody.reasoning_effort).toBe('low')
    const xhighBody: Record<string, unknown> = {}
    applyReasoningToBody(
      { wireFormat: 'openai_chat', baseUrl: 'https://api.x.ai/v1', model: 'grok-4.6' },
      xhighBody,
      'xhigh',
    )
    expect(xhighBody.reasoning_effort).toBe('xhigh')
  })

  it('openai_responses xhigh', () => {
    const body: Record<string, unknown> = {}
    applyReasoningToBody(
      { wireFormat: 'openai_responses', model: 'gpt-5.1-codex-max' },
      body,
      'xhigh',
    )
    expect(body.reasoning).toEqual({ effort: 'xhigh', summary: 'auto' })
  })

  it('矩阵覆盖全部方言', () => {
    expect(Object.keys(REASONING_PARAM_MATRIX).length).toBeGreaterThanOrEqual(6)
  })
})
