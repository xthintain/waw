import { afterEach, describe, expect, it } from 'vitest'
import { buildToolContext } from './tool-context.js'
import { clearSessionWorkspaces, localWorkspace, setSessionWorkspace } from './session-workspace.js'

afterEach(() => clearSessionWorkspaces())

const signal = new AbortController().signal

describe('buildToolContext', () => {
  it('falls back to the run root for an unbound conversation', () => {
    const ctx = buildToolContext({ signal, runWorkspaceRoot: '/host/default' })
    expect(ctx.workspaceRoot).toBe('/host/default')
  })

  it('uses the project bound to the calling conversation', () => {
    setSessionWorkspace('conv-a', localWorkspace('/home/me/proj-a'))
    setSessionWorkspace('conv-b', localWorkspace('/home/me/proj-b'))
    expect(
      buildToolContext({ sessionId: 'conv-a', signal, runWorkspaceRoot: '/host/default' })
        .workspaceRoot,
    ).toBe('/home/me/proj-a')
    expect(
      buildToolContext({ sessionId: 'conv-b', signal, runWorkspaceRoot: '/host/default' })
        .workspaceRoot,
    ).toBe('/home/me/proj-b')
  })

  it('is resolved per call, so a mid-turn switch reaches the next tool', () => {
    // `workspace::switch` inside a turn binds the conversation; a context built
    // once per RUN would keep writing the old directory while the switch's tool
    // result said otherwise.
    setSessionWorkspace('conv', localWorkspace('/home/me/before'))
    const first = buildToolContext({ sessionId: 'conv', signal, runWorkspaceRoot: '/host' })
    setSessionWorkspace('conv', localWorkspace('/home/me/after'))
    const second = buildToolContext({ sessionId: 'conv', signal, runWorkspaceRoot: '/host' })
    expect(first.workspaceRoot).toBe('/home/me/before')
    expect(second.workspaceRoot).toBe('/home/me/after')
  })

  it('carries the remote root, which is where its tools are routed', () => {
    setSessionWorkspace('remote', { kind: 'remote', sshHost: 'edge', root: '/srv/app' })
    expect(
      buildToolContext({ sessionId: 'remote', signal, runWorkspaceRoot: '/host' }).workspaceRoot,
    ).toBe('/srv/app')
  })
})
