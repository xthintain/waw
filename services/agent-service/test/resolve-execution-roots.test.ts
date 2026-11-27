import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  isPathInsideAnyRoot,
  isSamePath,
  multiWorkspaceEnabled,
  normalizeRootPath,
  resolveExecutionRoots,
  resolvePathAgainstRoots,
} from '../src/business/workspaces/resolve-execution-roots'

// 期望值一律过平台 resolve：win32 下 '/home/u' 会折成 '<盘符>:\home\u'。
const abs = (p: string): string => normalizeRootPath(p)

describe('resolveExecutionRoots', () => {
  it('无 project 时回退全局根', () => {
    const r = resolveExecutionRoots({
      enabled: true,
      globalRoot: '/home/u/default',
      project: null,
    })
    expect(r.primaryRoot).toBe(abs('/home/u/default'))
    expect(r.writableRoots).toEqual([abs('/home/u/default')])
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
    expect(r.primaryRoot).toBe(abs('/repos/app'))
    expect(r.writableRoots).toEqual([abs('/repos/app'), abs('/repos/docs')])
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
    expect(r.primaryRoot).toBe(abs('/g'))
    expect(r.writableRoots).toEqual([abs('/g')])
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
    if (ok.ok) expect(ok.path).toBe(resolve('/a', 'foo.txt'))
    const bad = resolvePathAgainstRoots(['/a'], '/a', '/etc/passwd')
    expect(bad.ok).toBe(false)
  })

  it('isPathInsideRoot 不把 `..foo` 同名字段当上跳', () => {
    const root = abs('/repo')
    expect(isPathInsideAnyRoot([root], resolve(root, '..foo', 'x'))).toBe(true)
    expect(isPathInsideAnyRoot([root], resolve(root, '..', 'x'))).toBe(false)
  })
})

describe('isSamePath', () => {
  it('treats separators and trailing separators as the same path', () => {
    const root = abs('/repo/app')
    expect(isSamePath(root, `${root}/`)).toBe(true)
    expect(isSamePath(root, root)).toBe(true)
    expect(isSamePath(root, abs('/repo/other'))).toBe(false)
    // A child is inside the root, not the root itself.
    expect(isSamePath(root, abs('/repo/app/src'))).toBe(false)
  })

  // Windows paths are case-insensitive and `path.relative` knows it; a raw `===`
  // guard let `d:\waw` through to a recursive delete of `D:\waw`.
  it.skipIf(process.platform !== 'win32')('ignores drive and segment case on win32', () => {
    expect(isSamePath('C:\\Work\\App', 'c:\\work\\app')).toBe(true)
    expect(isSamePath('C:/Work/App/', 'c:\\work\\app')).toBe(true)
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
