// resolve-execution-roots 围栏判定回归：Windows 反斜杠子路径必须 inside（曾因硬编码
// '/' 前缀拼接误判 outside），外部/兄弟前缀路径必须 outside。
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import {
  isPathInsideAnyRoot,
  isPathInsideRoot,
  resolvePathAgainstRoots,
} from './resolve-execution-roots'

describe('isPathInsideRoot', () => {
  const root = resolve('/repo/session-worktree')
  test('root 自身 inside', () => {
    expect(isPathInsideRoot(root, resolve(root))).toBe(true)
  })

  test('合法子路径 inside（Windows 反斜杠下亦成立）', () => {
    expect(isPathInsideRoot(root, resolve(root, 'hello-wa.txt'))).toBe(true)
    expect(isPathInsideRoot(root, resolve(root, 'docs', 'a.md'))).toBe(true)
  })

  test('外部父子路径 outside（../ 逃逸）', () => {
    expect(isPathInsideRoot(root, resolve('/repo'))).toBe(false)
    expect(isPathInsideRoot(root, resolve('/repo/session-worktree-other'))).toBe(false)
  })

  test('外部绝对路径 outside', () => {
    expect(isPathInsideRoot(root, resolve(root, '..', '..', 'elsewhere', 'f.txt'))).toBe(false)
  })
})

describe('resolvePathAgainstRoots', () => {
  const root = resolve('/repo/session-worktree')
  test('相对路径解析到 primary 根内 → ok', () => {
    const r = resolvePathAgainstRoots([root], root, 'hello-wa.txt')
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.path).toBe(resolve(root, 'hello-wa.txt'))
    }
  })

  test('根内绝对路径 → ok；根外 → outside', () => {
    expect(resolvePathAgainstRoots([root], root, resolve(root, 'a/b.txt')).ok).toBe(true)
    expect(resolvePathAgainstRoots([root], root, resolve('/repo/other', 'x.txt')).ok).toBe(false)
  })

  test('多根：任一 roots 内 → ok', () => {
    const root2 = resolve('/repo/second-root')
    expect(isPathInsideAnyRoot([root, root2], resolve(root2, 'y.txt'))).toBe(true)
  })
})
