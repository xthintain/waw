/**
 * Workspace bindings outlive a host restart.
 *
 * They used to live only in process memory, so re-opening a conversation after
 * the shell restarted fell back to the host's cwd — from the user's point of
 * view the project's files had vanished. The host now hydrates from meta.sqlite
 * at boot and mirrors every bind/clear through a persister.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  clearSessionWorkspaces,
  getSessionWorkspace,
  hydrateSessionWorkspaces,
  localWorkspace,
  setSessionWorkspace,
  setWorkspacePersister,
} from '../src/agent/session-workspace.js'

afterEach(() => {
  setWorkspacePersister(null)
  clearSessionWorkspaces()
})

describe('session workspace persistence', () => {
  it('hydrates local and remote bindings, skipping malformed rows', () => {
    const loaded = hydrateSessionWorkspaces([
      { sessionId: 'local', binding: localWorkspace('/tmp/project') },
      {
        sessionId: 'remote',
        binding: { kind: 'remote', sshHost: 'edge', root: '/data/ws' },
      },
      // Missing root: stored rows are validated, not trusted.
      { sessionId: 'bad', binding: { kind: 'local', root: '' } },
    ] as never)
    expect(loaded).toBe(2)
    expect(getSessionWorkspace('local')).toEqual({ kind: 'local', root: '/tmp/project' })
    expect(getSessionWorkspace('remote')).toEqual({
      kind: 'remote',
      sshHost: 'edge',
      root: '/data/ws',
    })
    expect(getSessionWorkspace('bad')).toBeNull()
  })

  it('mirrors every bind and clear through the persister', () => {
    const written: Array<{ id: string; next: unknown }> = []
    setWorkspacePersister((id, next) => written.push({ id, next }))

    setSessionWorkspace('conv-1', localWorkspace('/tmp/a'))
    setSessionWorkspace('conv-1', null)

    expect(written).toEqual([
      { id: 'conv-1', next: { kind: 'local', root: '/tmp/a' } },
      { id: 'conv-1', next: null },
    ])
  })

  it('does not persist the process-default bucket', () => {
    const written: string[] = []
    setWorkspacePersister((id) => written.push(id))
    // '' (or 'new') is "no conversation yet", not a row in the meta table.
    setSessionWorkspace('new', localWorkspace('/tmp/a'))
    setSessionWorkspace(null, localWorkspace('/tmp/b'))
    expect(written).toEqual([])
  })
})
