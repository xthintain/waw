import { describe, expect, it } from 'vitest'
import { resolvePathAgainstRoots } from './resolve-path.js'
import { createShellExecHandler } from './shell-exec.js'
import { join } from 'node:path'
import type { ToolContext } from '../types.js'

function fakeCtx(): ToolContext {
  return { requestId: 'r', signal: new AbortController().signal, workspaceRoot: process.cwd() }
}

describe('resolvePathAgainstRoots', () => {
  const root = join(process.cwd(), 'ws')
  it('resolves inside the root', () => {
    expect(resolvePathAgainstRoots(root, 'docs/a.md').ok).toBe(true)
  })
  it('rejects escapes', () => {
    expect(resolvePathAgainstRoots(root, '../outside').ok).toBe(false)
    expect(resolvePathAgainstRoots(root, 'C:/Windows').ok).toBe(false)
  })
})

describe('shell::exec handler', () => {
  it('returns a blacklist marker for a destructive command', async () => {
    const h = createShellExecHandler({ whitelist: [], blacklist: ['del /s /q *'] })
    const res = await h({ command: 'del /s /q C:\\tmp' }, fakeCtx())
    const first = res.content[0]
    expect(first?.type).toBe('text')
    if (first?.type === 'text') {
      expect(first.text).toContain('shell_approval_required')
    }
  })
})
