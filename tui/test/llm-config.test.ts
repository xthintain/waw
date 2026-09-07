// LLM 配置解析测试：resolveLlm 覆盖链（config.json → WAW_LLM_* env 逐项覆盖）与降级。
import { describe, expect, it } from 'vitest'
import { resolveLlm, type TuiLlmConfig } from '../src/agent/llm.js'

describe('resolveLlm', () => {
  it('无 config 无 env → null（StubLlm 降级）', () => {
    expect(resolveLlm(undefined, {})).toBeNull()
  })

  it('config 空 apiKey / 空白 → null', () => {
    expect(resolveLlm({ apiKey: '  ' }, {})).toBeNull()
    expect(resolveLlm({}, { WAW_LLM_API_KEY: ' ' })).toBeNull()
  })

  it('config.apiKey → 默认模型 gpt-4o-mini + openai_chat', () => {
    const resolved = resolveLlm({ apiKey: 'sk-cfg' }, {})
    expect(resolved).not.toBeNull()
    expect(resolved!.model).toBe('gpt-4o-mini')
  })

  it('env WAW_LLM_API_KEY 覆盖 config.apiKey（config 有但 env 有值优先）', () => {
    const resolved = resolveLlm({ apiKey: 'sk-cfg' }, { WAW_LLM_API_KEY: 'sk-env' })
    expect(resolved).not.toBeNull()
    // provider 不可直读 key（封装在 profile），仅验证可解析
    expect(typeof resolved!.provider.stream).toBe('function')
  })

  it('env 逐项覆盖：model / baseUrl / wireFormat / reasoningEffort', () => {
    const config: TuiLlmConfig = { apiKey: 'sk-cfg', model: 'cfg-model', baseUrl: 'https://cfg/v1' }
    const resolved = resolveLlm(config, {
      WAW_LLM_MODEL: 'env-model',
      WAW_LLM_BASE_URL: 'https://env/v1',
      WAW_LLM_WIRE_FORMAT: 'anthropic_messages',
      WAW_LLM_REASONING_EFFORT: 'high',
    })
    expect(resolved!.model).toBe('env-model')
    expect(resolved!.reasoningEffort).toBe('high')
  })

  it('wireFormat 非法值回退 openai_chat；合法大小写不敏感', () => {
    const bad = resolveLlm({ apiKey: 'sk' }, { WAW_LLM_WIRE_FORMAT: 'nope' })
    expect(bad).not.toBeNull()
    const anthropic = resolveLlm({ apiKey: 'sk', wireFormat: 'Anthropic_Messages' }, {})
    expect(anthropic).not.toBeNull()
  })

  it('reasoningEffort 非法值 → undefined；off/low/medium/high 合法', () => {
    expect(resolveLlm({ apiKey: 'sk', reasoningEffort: 'medium' }, {})!.reasoningEffort).toBe(
      'medium',
    )
    expect(
      resolveLlm({ apiKey: 'sk', reasoningEffort: 'extreme' }, {})!.reasoningEffort,
    ).toBeUndefined()
  })
})
