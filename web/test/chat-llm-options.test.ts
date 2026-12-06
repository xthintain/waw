import { describe, expect, it } from 'vitest'
import { pickInitialChatModel } from '../src/lib/chat-llm-options'

const modelIds = ['model-a', 'model-b', 'model-c']

describe('pickInitialChatModel', () => {
  it('会话绑定优先于全局 active（防止 reload 覆盖会话选择）', () => {
    expect(
      pickInitialChatModel({
        modelIds,
        activeModelId: 'model-a',
        sessionModelId: 'model-b',
        storedModelId: 'model-c',
      }),
    ).toBe('model-b')
  })

  it('会话绑定已失效时回退到全局 active', () => {
    expect(
      pickInitialChatModel({
        modelIds,
        activeModelId: 'model-a',
        sessionModelId: 'model-gone',
      }),
    ).toBe('model-a')
  })

  it('没有会话绑定时跟随全局 active', () => {
    expect(
      pickInitialChatModel({
        modelIds,
        activeModelId: 'model-c',
        sessionModelId: null,
        storedModelId: 'model-b',
      }),
    ).toBe('model-c')
  })

  it('active 也失效时依次回退到缓存与第一个模型', () => {
    expect(
      pickInitialChatModel({
        modelIds,
        activeModelId: 'model-gone',
        storedModelId: 'model-b',
      }),
    ).toBe('model-b')
    expect(
      pickInitialChatModel({
        modelIds,
        activeModelId: null,
        storedModelId: 'model-gone',
      }),
    ).toBe('model-a')
    expect(pickInitialChatModel({ modelIds: [], activeModelId: null })).toBe('')
  })
})
