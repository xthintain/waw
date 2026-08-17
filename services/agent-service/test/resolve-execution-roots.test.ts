import { describe, expect, it } from 'vitest'
import {
  isPathInsideAnyRoot,
  multiWorkspaceEnabled,
  resolveExecutionRoots,
  resolvePathAgainstRoots,
} from '../src/business/workspaces/resolve-execution-roots'

describe('resolveExecutionRoots', () => {
  it('无 project 时回退全局根', () => {
    const r = resolveExecutionRoots({
      enabled: true,
      globalRoot: '/home/u/default',
      project: null,
    })
    expect(r.primaryRoot).toBe('/home/u/default')
    expect(r.writableRoots).toEqual(['/home/u/default'])
  })

  it('project 合并 primary + extraRoots', () => {
    const r = resolveExecutionRoots({
      enabled: true,
      globalRoot: '/home/u/default',
      project: {
        id: 'wp1',
        name: 'App',
        primaryRoot: '/repos/app',
        extraRoots: ['/repos/docs', '/repos/app'],
      },
    })
    expect(r.primaryRoot).toBe('/repos/app')
    expect(r.writableRoots).toEqual(['/repos/app', '/repos/docs'])
    expect(r.workspaceId).toBe('wp1')
  })

  it('会话 remote 覆盖 project remote', () => {
    const r = resolveExecutionRoots({
      enabled: true,
      globalRoot: '/x',
      project: {
        id: 'wp1',
        name: 'A',
        primaryRoot: '/a',
        extraRoots: [],
        remoteTargetId: 'rt-project',
      },
      sessionRemoteTargetId: 'rt-session',
    })
    expect(r.remoteTargetId).toBe('rt-session')
  })

  it('关闭多工作区时忽略 project', () => {
    const r = resolveExecutionRoots({
      enabled: false,
      globalRoot: '/g',
      project: {
        id: 'wp1',
        name: 'A',
        primaryRoot: '/a',
        extraRoots: ['/b'],
      },
    })
    expect(r.primaryRoot).toBe('/g')
    expect(r.writableRoots).toEqual(['/g'])
  })
})

describe('path fence', () => {
  it('isPathInsideAnyRoot', () => {
    expect(isPathInsideAnyRoot(['/a', '/b'], '/a/x')).toBe(true)
    expect(isPathInsideAnyRoot(['/a', '/b'], '/c/x')).toBe(false)
  })

  it('resolvePathAgainstRoots 相对 primary', () => {
    const ok = resolvePathAgainstRoots(['/a', '/b'], '/a', 'foo.txt')
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.path).toBe('/a/foo.txt')
    const bad = resolvePathAgainstRoots(['/a'], '/a', '/etc/passwd')
    expect(bad.ok).toBe(false)
  })
})

describe('multiWorkspaceEnabled', () => {
  it('默认开启', () => {
    const prev = process.env.WAW_MULTI_WORKSPACE
    delete process.env.WAW_MULTI_WORKSPACE
    expect(multiWorkspaceEnabled()).toBe(true)
    process.env.WAW_MULTI_WORKSPACE = '0'
    expect(multiWorkspaceEnabled()).toBe(false)
    if (prev === undefined) delete process.env.WAW_MULTI_WORKSPACE
    else process.env.WAW_MULTI_WORKSPACE = prev
  })
})
