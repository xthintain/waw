import { describe, expect, it } from 'vitest'
import { buildHitlView } from './hitl-confirm'

describe('buildHitlView', () => {
  it('classifies shell_approval into binary confirm with structured rule, env, and command', () => {
    const view = buildHitlView({
      id: 'h1',
      kind: 'shell_approval',
      prompt:
        'Shell command matched the blacklist rule "builtin:recursive-remove" (Linux sh). Run it anyway?\n\ncd /tmp && rm -rf pki-dbg',
      shell: {
        matchedRule: 'builtin:recursive-remove',
        command: 'cd /tmp && rm -rf pki-dbg',
      },
    })
    expect(view).toMatchObject({
      mode: 'binary_confirm',
      risk: 'danger',
      title: '安全确认',
      rule: 'builtin:recursive-remove',
      shellEnv: 'Linux sh',
      command: 'cd /tmp && rm -rf pki-dbg',
      allowLabel: '允许执行',
      denyLabel: '拒绝',
    })
    expect(view.markdownPrompt).toBeUndefined()
  })

  it('upgrades legacy shell blacklist checkpoints that lacked kind/shell metadata', () => {
    const view = buildHitlView({
      id: 'h2',
      prompt:
        'Shell command matched the blacklist rule "builtin:recursive-remove" (Linux sh). Run it anyway?\n\nrm -rf /tmp/x',
    })
    expect(view.mode).toBe('binary_confirm')
    expect(view.risk).toBe('danger')
    expect(view.rule).toBe('builtin:recursive-remove')
    expect(view.command).toBe('rm -rf /tmp/x')
  })

  it('classifies tool_approval into binary confirm without free-text input', () => {
    const blacklist = buildHitlView({
      id: 'h3',
      kind: 'tool_approval',
      prompt: 'Tool "shell::exec" matched the blacklist rule "no-shell". Run it anyway?',
    })
    expect(blacklist).toMatchObject({
      mode: 'binary_confirm',
      risk: 'danger',
      rule: 'no-shell',
    })

    const confirm = buildHitlView({
      id: 'h4',
      kind: 'tool_approval',
      prompt: 'Restart the host?',
    })
    expect(confirm).toMatchObject({
      mode: 'binary_confirm',
      risk: 'neutral',
      title: '执行确认',
      markdownPrompt: 'Restart the host?',
    })
  })

  it('keeps ask_human questions in question mode with options or free-text input', () => {
    const withOptions = buildHitlView({
      id: 'h5',
      kind: 'ask_human',
      prompt: 'Choose a deploy target',
      options: [{ value: 'a', label: 'Staging' }],
    })
    expect(withOptions.mode).toBe('question')
    expect(withOptions.title).toBe('需要选择')

    const freeform = buildHitlView({
      id: 'h6',
      kind: 'ask_human',
      prompt: 'Provide the branch name',
    })
    expect(freeform.mode).toBe('question')
    expect(freeform.title).toBe('需要回复')
  })
})
