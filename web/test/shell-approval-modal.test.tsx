import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ShellApprovalModal } from '../src/components/chat/ShellApprovalModal'
import { SHELL_HITL_APPROVE, SHELL_HITL_DENY } from '@waw/shared-types'

afterEach(() => cleanup())

describe('ShellApprovalModal', () => {
  it('允许回传 approve', () => {
    const onRespond = vi.fn()
    render(
      <ShellApprovalModal
        pending={{
          callId: 'c1',
          prompt: 'ask',
          kind: 'shell_approval',
          shell: { command: 'sudo apt update', matchedRule: 'sudo *' },
        }}
        onRespond={onRespond}
      />,
    )
    expect(screen.getByText('Shell 越权请求')).toBeTruthy()
    expect(screen.getByText('sudo apt update')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '允许执行' }))
    expect(onRespond).toHaveBeenCalledWith(SHELL_HITL_APPROVE)
  })

  it('拒绝回传 deny', () => {
    const onRespond = vi.fn()
    render(
      <ShellApprovalModal
        pending={{
          callId: 'c2',
          prompt: 'ask',
          kind: 'shell_approval',
          shell: { command: 'rm -rf /tmp/x', matchedRule: 'rm -rf *' },
        }}
        onRespond={onRespond}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
    expect(onRespond).toHaveBeenCalledWith(SHELL_HITL_DENY)
  })
})
