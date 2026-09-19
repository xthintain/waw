import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ChatModelOption } from '../src/components/chat/ChatModelControls'
import { TreeComposer } from '../src/components/engineering-tree/TreeComposer'

const option = {
  model: {
    id: 'm1',
    providerId: 'p',
    modelId: 'gpt',
    label: 'demo-model',
    active: true,
    contextTokens: 1,
    compressThresholdTokens: 1,
    defaultReasoningEffort: 'off',
    supportedReasoningEfforts: ['off', 'low'],
    createdAt: '',
    updatedAt: '',
  },
  provider: {
    id: 'p',
    name: 'demo',
    baseUrl: '',
    wireFormat: 'openai_chat',
    authStrategy: 'bearer',
    temperature: 0,
    hasApiKey: false,
    createdAt: '',
    updatedAt: '',
  },
} as ChatModelOption

describe('TreeComposer', () => {
  it('模型与推理在输入框下方，主栏没有上下文或远程字样', () => {
    const onOpenMore = vi.fn()
    render(
      <TreeComposer
        busy={false}
        connected
        pendingFiles={[]}
        onPickFiles={() => undefined}
        onSubmit={() => undefined}
        onInterrupt={() => undefined}
        modelLoading={false}
        modelError={null}
        modelOptions={[option]}
        selectedModelId="m1"
        reasoningEffort="off"
        reasoningOptions={[
          { value: 'off', label: 'off' },
          { value: 'low', label: 'low' },
        ]}
        onModelChange={() => undefined}
        onReasoningChange={() => undefined}
        onOpenMore={onOpenMore}
      />,
    )
    const input = screen.getByRole('textbox', { name: '消息' })
    const model = screen.getByRole('button', { name: '模型' })
    expect(input.compareDocumentPosition(model) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByRole('group', { name: '推理强度' })).toBeTruthy()
    expect(screen.queryByText('上下文')).toBeNull()
    expect(screen.queryByText('远程')).toBeNull()
    expect(screen.queryByText('执行面')).toBeNull()
    expect(screen.queryByText('重新生成')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '更多功能' }))
    expect(onOpenMore).toHaveBeenCalled()
    const more = screen.getByRole('button', { name: '更多功能' })
    expect(more.className).toContain('g-composer__more')
  })
})
