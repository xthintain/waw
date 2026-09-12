import { describe, expect, it } from 'vitest'
import { resolvePathAgainstRoots } from './resolve-path.js'
import { createShellExecHandler } from './shell-exec.js'
import { createFsReadFileHandler } from './fs-read-file.js'
import { createFsWriteFileHandler as writeH } from './fs-write-file.js'
import { unlink } from 'node:fs/promises'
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

describe('fs read/write handlers', () => {
  it('writes then reads a file in the workspace root', async () => {
    const root = process.cwd()
    const w = writeH(root)
    const target = join(root, 'tmp-spec-a-test.txt')
    await w({ path: target, content: 'hello' }, fakeCtx())
    const r = createFsReadFileHandler(root)
    const res = await r({ path: target }, fakeCtx())
    expect(res.content[0]).toEqual({ type: 'text', text: 'hello' })
    await unlink(target)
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
