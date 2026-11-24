import { beforeEach, describe, expect, it } from 'vitest'
import {
  boundRootFor,
  clearSessionWorkspaces,
  formatRemoteLocation,
  getRemoteWorkspace,
  getSessionWorkspace,
  localRootFor,
  parseRemoteLocation,
  setSessionWorkspace,
} from './session-workspace.js'

describe('parseRemoteLocation', () => {
  it('reads an ssh config alias and absolute path', () => {
    expect(parseRemoteLocation('ssh://edge-dev/data/ws')).toEqual({
      kind: 'remote',
      sshHost: 'edge-dev',
      root: '/data/ws',
    })
  })

  it('rejects local paths and urls', () => {
    expect(parseRemoteLocation('/data/ws')).toBeNull()
    expect(parseRemoteLocation('agentWs://pod@127.0.0.1/remote-agent')).toBeNull()
  })

  it('returns null for a malformed percent escape instead of throwing', () => {
    // `new URL` accepts this; decoding the pathname throws URIError, and a throw
    // here turned a typo into a 500 from POST /workspace.
    expect(parseRemoteLocation('ssh://edge/%')).toBeNull()
    expect(parseRemoteLocation('ssh://edge/%zz')).toBeNull()
  })

  it('reads a Windows drive root written as ssh://host/C:/…', () => {
    expect(parseRemoteLocation('ssh://win/C:/Users/qthin/ws')).toEqual({
      kind: 'remote',
      sshHost: 'win',
      root: 'C:/Users/qthin/ws',
    })
    expect(parseRemoteLocation('ssh://win/c:%5CUsers%5Cqthin%5Cws')).toEqual({
      kind: 'remote',
      sshHost: 'win',
      root: 'C:/Users/qthin/ws',
    })
    expect(parseRemoteLocation('ssh://win/C:/')).toEqual({
      kind: 'remote',
      sshHost: 'win',
      root: 'C:/',
    })
  })
})

describe('session workspace', () => {
  beforeEach(() => clearSessionWorkspaces())

  it('keeps each conversation on its own remote root', () => {
    setSessionWorkspace('conv-a', { kind: 'remote', sshHost: 'edge', root: '/data/a' })
    setSessionWorkspace('conv-b', { kind: 'remote', sshHost: 'edge', root: '/data/b' })
    expect(getSessionWorkspace('conv-a')?.root).toBe('/data/a')
    expect(getSessionWorkspace('conv-b')?.root).toBe('/data/b')
    setSessionWorkspace('conv-b', null)
    expect(getSessionWorkspace('conv-a')?.root).toBe('/data/a')
    expect(getSessionWorkspace('conv-b')).toBeNull()
  })

  it('does not let a local conversation clear a remote one', () => {
    setSessionWorkspace('remote-1', { kind: 'remote', sshHost: 'edge', root: '/srv/ws' })
    // A local project posts an empty workspace for ITS OWN session.
    setSessionWorkspace('local-1', null)
    expect(getSessionWorkspace('remote-1')?.root).toBe('/srv/ws')
    expect(getSessionWorkspace('local-1')).toBeNull()
  })

  it('treats a brand-new conversation as unbound', () => {
    setSessionWorkspace('new', { kind: 'remote', sshHost: 'edge', root: '/srv/ws' })
    expect(getSessionWorkspace('new')?.root).toBe('/srv/ws')
  })

  it('keeps a local project per conversation, beside the remote ones', () => {
    setSessionWorkspace('local-a', { kind: 'local', root: '/home/me/proj-a' })
    setSessionWorkspace('remote-b', { kind: 'remote', sshHost: 'edge', root: '/srv/b' })
    expect(localRootFor('local-a', '/host/cwd')).toBe('/home/me/proj-a')
    // A remote root is elsewhere: local tools keep the host's default.
    expect(localRootFor('remote-b', '/host/cwd')).toBe('/host/cwd')
    expect(boundRootFor('remote-b', '/host/cwd')).toBe('/srv/b')
    expect(localRootFor('unbound', '/host/cwd')).toBe('/host/cwd')
    expect(getRemoteWorkspace('local-a')).toBeNull()
    expect(getRemoteWorkspace('remote-b')).toMatchObject({ sshHost: 'edge' })
  })

  it('drops a malformed local binding instead of trusting it', () => {
    setSessionWorkspace('bad', { kind: 'local', root: '' })
    expect(getSessionWorkspace('bad')).toBeNull()
    expect(localRootFor('bad', '/host/cwd')).toBe('/host/cwd')
  })

  it('keeps a Windows remote root and normalises how it was spelled', () => {
    setSessionWorkspace('win-1', {
      kind: 'remote',
      sshHost: 'win',
      root: 'c:\\Users\\qthin\\ws\\',
    })
    expect(getSessionWorkspace('win-1')?.root).toBe('C:/Users/qthin/ws')
    expect(getRemoteWorkspace('win-1')).toMatchObject({ sshHost: 'win' })
    expect(boundRootFor('win-1', '/host/cwd')).toBe('C:/Users/qthin/ws')
  })
})

describe('formatRemoteLocation', () => {
  it('round-trips through parseRemoteLocation, trailing slashes included', () => {
    for (const [host, root] of [
      ['oem', '/data1/workspace/infra'],
      ['edge-dev', '/data/ws/'],
      ['edge-dev', '/'],
    ] as const) {
      const location = formatRemoteLocation(host, root)
      expect(location).not.toBeNull()
      expect(parseRemoteLocation(location!)).toEqual({
        kind: 'remote',
        sshHost: host,
        root: root.replace(/\/+$/, '') || '/',
      })
    }
  })

  it('refuses what parseRemoteLocation would refuse', () => {
    expect(formatRemoteLocation('', '/w')).toBeNull()
    expect(formatRemoteLocation('oem', 'relative')).toBeNull()
    expect(formatRemoteLocation('bad host', '/w')).toBeNull()
    expect(formatRemoteLocation('oem', '')).toBeNull()
  })

  it('round-trips a Windows drive root, wherever the slashes were', () => {
    for (const root of ['C:/Users/qthin/ws', 'C:\\Users\\qthin\\ws\\', 'C:/']) {
      const location = formatRemoteLocation('win', root)
      expect(location).toBe(root === 'C:/' ? 'ssh://win/C:/' : 'ssh://win/C:/Users/qthin/ws')
      expect(parseRemoteLocation(location!)).toEqual({
        kind: 'remote',
        sshHost: 'win',
        root: root === 'C:/' ? 'C:/' : 'C:/Users/qthin/ws',
      })
    }
  })
})

describe('resolveRemoteCwd (remote-exec)', () => {
  it('maps . and relative paths onto the remote root', async () => {
    const mod = await import('../../../desktop/agent-desktop/src/plugins/remote-exec.mjs' as string)
    const resolveRemoteCwd = mod.resolveRemoteCwd as (root: string, cwd?: string) => string
    expect(resolveRemoteCwd('/home/oem', undefined)).toBe('/home/oem')
    expect(resolveRemoteCwd('/home/oem', '.')).toBe('/home/oem')
    expect(resolveRemoteCwd('/home/oem', './')).toBe('/home/oem')
    expect(resolveRemoteCwd('/home/oem', 'src')).toBe('/home/oem/src')
    expect(resolveRemoteCwd('/home/oem', './src')).toBe('/home/oem/src')
    expect(resolveRemoteCwd('/home/oem', '/tmp')).toBe('/tmp')
  })

  it('maps cwd onto a Windows remote root', async () => {
    const mod = await import('../../../desktop/agent-desktop/src/plugins/remote-exec.mjs' as string)
    const resolveRemoteCwd = mod.resolveRemoteCwd as (root: string, cwd?: string) => string
    expect(resolveRemoteCwd('C:/Users/q/ws', undefined)).toBe('C:/Users/q/ws')
    expect(resolveRemoteCwd('C:\\Users\\q\\ws\\', '.')).toBe('C:/Users/q/ws')
    expect(resolveRemoteCwd('C:/Users/q/ws', 'src')).toBe('C:/Users/q/ws/src')
    expect(resolveRemoteCwd('C:/Users/q/ws', 'src\\app.ts')).toBe('C:/Users/q/ws/src/app.ts')
    // `/x` is the current drive's root on Windows, not a path under the workspace.
    expect(resolveRemoteCwd('C:/Users/q/ws', '/tmp')).toBe('C:/tmp')
    expect(resolveRemoteCwd('C:/Users/q/ws', 'D:/other')).toBe('D:/other')
    expect(resolveRemoteCwd('C:/', 'x')).toBe('C:/x')
  })
})
