import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { WorkflowTemplate } from '@waw/shared-types'
import { describe, expect, it, vi } from 'vitest'

const templates: WorkflowTemplate[] = [
  {
    id: 'tpl-1',
    userId: 'u',
    name: '示例模板',
    description: '用于编辑入口测试',
    prompt: {
      '1': { class_type: 'InputText', inputs: { text: '你好' } },
    },
    createdAt: '2026-08-13T00:00:00.000Z',
    updatedAt: '2026-08-13T00:00:00.000Z',
  },
]

const workflowsApi = vi.hoisted(() => ({
  listTemplates: vi.fn(async () => templates),
  objectInfo: vi.fn(async () => ({
    InputText: {},
    Agent: {},
    Output: {},
  })),
  createTemplate: vi.fn(),
  updateTemplate: vi.fn(),
  removeTemplate: vi.fn(),
}))

vi.mock('../src/services/api', () => ({
  workflowsApi,
  formatApiError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}))

vi.mock('../src/components/workflows/canvas', () => ({
  WorkflowCanvasEditor: (props: {
    mode: 'create' | 'edit'
    template?: WorkflowTemplate | null
    onClose: (didSave: boolean) => void
  }) => (
    <div data-testid="workflow-canvas-editor">
      <p>{props.mode === 'create' ? '新建模板' : '编辑模板'}</p>
      <p>{props.template?.name ?? '空白模板'}</p>
      <button type="button">运行</button>
      <button type="button">保存</button>
      <button type="button" onClick={() => props.onClose(false)}>
        返回
      </button>
    </div>
  ),
}))

describe('WorkflowsPage canvas editor entry', () => {
  it('模板卡片有编辑按钮；新建进入画布壳', async () => {
    const { WorkflowsPage } = await import('../src/pages/WorkflowsPage')
    render(<WorkflowsPage />)

    await waitFor(() => expect(screen.getByText('示例模板')).toBeTruthy())
    expect(screen.getByRole('button', { name: '编辑' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '新建模板' }))
    expect(screen.getByTestId('workflow-canvas-editor')).toBeTruthy()
    expect(screen.getByText('空白模板')).toBeTruthy()
    expect(screen.getByRole('button', { name: '运行' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '保存' })).toBeTruthy()
    expect(screen.queryByText('prompt JSON')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    await waitFor(() => expect(screen.getByText('示例模板')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    expect(screen.getByTestId('workflow-canvas-editor')).toBeTruthy()
    expect(screen.getByText('编辑模板')).toBeTruthy()
    expect(screen.getByText('示例模板')).toBeTruthy()
  })
})
