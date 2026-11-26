import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceSwitchModal } from '../src/components/chat/WorkspaceSwitchModal'
import { WorkspaceProjectModal } from '../src/components/chat/WorkspaceProjectModal'
import { WORKSPACE_HITL_APPROVE, WORKSPACE_HITL_DENY } from '@waw/shared-types'

afterEach(() => cleanup())

describe('WorkspaceSwitchModal', () => {
  it('move_workspace：确认回传 approve', () => {
    const onRespond = vi.fn()
    render(
      <WorkspaceSwitchModal
        pending={{
          callId: 'c1',
          prompt: 'ask',
          kind: 'workspace_switch',
          workspace: {
            mode: 'move_workspace',
            from: '/old/root',
            to: '/new/root',
            reason: '切到目标项目',
          },
        }}
        onRespond={onRespond}
      />,
    )
    expect(screen.getByText('切换根目录并迁移会话')).toBeTruthy()
    expect(screen.getByText('/old/root')).toBeTruthy()
    expect(screen.getByText('/new/root')).toBeTruthy()
    expect(screen.getByText('切到目标项目')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '确认切换' }))
    expect(onRespond).toHaveBeenCalledWith(WORKSPACE_HITL_APPROVE)
  })

  it('move_session：拒绝回传 deny', () => {
    const onRespond = vi.fn()
    render(
      <WorkspaceSwitchModal
        pending={{
          callId: 'c2',
          prompt: 'ask',
          kind: 'workspace_switch',
          workspace: { mode: 'move_session', from: 'alpha', to: 'beta' },
        }}
        onRespond={onRespond}
      />,
    )
    expect(screen.getByText('迁移会话到另一工作区')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
    expect(onRespond).toHaveBeenCalledWith(WORKSPACE_HITL_DENY)
  })
})

describe('WorkspaceProjectModal', () => {
  it('创建时提交 name / primary / extras', async () => {
    const onSubmit = vi.fn()
    render(
      <WorkspaceProjectModal
        mode="create"
        defaultPrimaryRoot="/tmp/seed"
        onClose={() => undefined}
        onSubmit={onSubmit}
      />,
    )
    expect((screen.getByPlaceholderText('默认取根目录文件夹名') as HTMLInputElement).value).toBe(
      'seed',
    )
    fireEvent.change(screen.getByPlaceholderText('每行一个绝对路径，或用逗号分隔'), {
      target: { value: '/tmp/docs\n/tmp/more' },
    })
    fireEvent.click(screen.getByRole('button', { name: '创建' }))
    expect(onSubmit).toHaveBeenCalledWith({
      name: 'seed',
      primaryRoot: '/tmp/seed',
      extraRoots: ['/tmp/docs', '/tmp/more'],
    })
  })

  it('目录名恰为 project 时默认名称保持 project，而不是回退「项目」', () => {
    const onSubmit = vi.fn()
    render(
      <WorkspaceProjectModal
        mode="create"
        defaultPrimaryRoot={'D:\\work\\project'}
        onClose={() => undefined}
        onSubmit={onSubmit}
      />,
    )
    expect((screen.getByPlaceholderText('默认取根目录文件夹名') as HTMLInputElement).value).toBe(
      'project',
    )
    fireEvent.click(screen.getByRole('button', { name: '创建' }))
    expect(onSubmit).toHaveBeenCalledWith({
      name: 'project',
      primaryRoot: 'D:\\work\\project',
      extraRoots: [],
    })
  })
})
