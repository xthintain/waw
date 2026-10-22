import { describe, expect, it } from 'vitest'
import { getActiveWorkspace, parseRemoteLocation, setActiveWorkspace } from './remote-binding.js'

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
})

describe('active workspace', () => {
  it('round-trips through globalThis', () => {
    setActiveWorkspace({ kind: 'remote', sshHost: 'edge', root: '/data' })
    expect(getActiveWorkspace()).toEqual({ kind: 'remote', sshHost: 'edge', root: '/data' })
    setActiveWorkspace(null)
    expect(getActiveWorkspace()).toBeNull()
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
})
