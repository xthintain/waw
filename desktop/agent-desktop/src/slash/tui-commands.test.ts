import { describe, expect, it } from 'vitest'
import { dispatchTuiSlash } from './tui-commands'

describe('desktop TUI slash commands', () => {
  it('serves goal status and controls through the host', () => {
    expect(dispatchTuiSlash('goal', '')).toMatchObject({ kind: 'goal', action: 'get' })
    expect(dispatchTuiSlash('goal', 'status')).toMatchObject({ kind: 'goal', action: 'get' })
    expect(dispatchTuiSlash('goal', 'pause')).toMatchObject({ kind: 'goal', action: 'pause' })
    expect(dispatchTuiSlash('goal', 'resume')).toMatchObject({ kind: 'goal', action: 'resume' })
    expect(dispatchTuiSlash('goal', 'activate')).toMatchObject({
      kind: 'goal',
      action: 'activate',
    })
    expect(dispatchTuiSlash('goal', 'clear')).toMatchObject({ kind: 'goal', action: 'clear' })
  })

  it('turns a goal objective into the clarifying instruction', () => {
    const result = dispatchTuiSlash('goal', '让登录页支持 SSO')
    expect(result?.kind).toBe('expand')
    if (result?.kind !== 'expand') return
    expect(result.command).toBe('goal')
    expect(result.prompt).toContain('让登录页支持 SSO')
    expect(result.prompt).toContain('cmd::goal::update')
  })

  it('creates, reads and controls plans', () => {
    expect(dispatchTuiSlash('plan', '')).toMatchObject({ kind: 'plan', action: 'get' })
    expect(dispatchTuiSlash('plan', 'pause')).toMatchObject({ kind: 'plan', action: 'pause' })
    expect(dispatchTuiSlash('plan', 'done')).toMatchObject({ kind: 'plan', action: 'done' })
    expect(dispatchTuiSlash('plan', 'feature 做搜索')).toMatchObject({
      kind: 'plan-create',
      objective: '做搜索',
      kindHint: 'feature',
    })
  })

  it('expands loop, btw and subagent prompts', () => {
    expect(dispatchTuiSlash('loop', '')).toMatchObject({ kind: 'error' })
    expect(dispatchTuiSlash('loop', '30m 检查 CI')).toMatchObject({
      kind: 'expand',
      command: 'loop',
    })
    expect(dispatchTuiSlash('btw', '')).toMatchObject({ kind: 'error' })
    expect(dispatchTuiSlash('btw', '为什么慢')).toMatchObject({ kind: 'expand', command: 'btw' })
    expect(dispatchTuiSlash('subagent', '')).toMatchObject({ kind: 'error' })
    expect(dispatchTuiSlash('subagent', '修测试')).toMatchObject({
      kind: 'expand',
      command: 'subagent',
    })
  })

  it('carries the explore topic as a model instruction', () => {
    expect(dispatchTuiSlash('explore', '登录链路')).toMatchObject({
      kind: 'explore',
      topic: '登录链路',
    })
    // Bare `/explore` only opens the panel (nothing to ask the model yet).
    expect(dispatchTuiSlash('explore', '  ')).toMatchObject({ kind: 'explore', topic: '' })
  })

  it('leaves host-only commands to the web dispatcher without a live host', () => {
    expect(dispatchTuiSlash('goal', 'pause', { live: false })).toBeNull()
    expect(dispatchTuiSlash('plan', 'pause', { live: false })).toBeNull()
    // Commands the shell serves itself stay available in demo mode.
    expect(dispatchTuiSlash('clear', '', { live: false })).toMatchObject({ kind: 'clear' })
  })
})
