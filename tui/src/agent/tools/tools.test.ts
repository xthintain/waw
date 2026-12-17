import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolvePathAgainstRoots } from './resolve-path.js'
import { createShellExecHandler } from './shell-exec.js'
import type { ToolContext } from '../types.js'

function fakeCtx(): ToolContext {
  return { requestId: 'r', signal: new AbortController().signal, workspaceRoot: process.cwd() }
}

describe('resolvePathAgainstRoots', () => {
  const root = join(process.cwd(), 'ws')
  it('resolves inside the root', () => {
    expect(resolvePathAgainstRoots(root, 'docs/a.md').ok).toBe(true)
    expect(resolvePathAgainstRoots(root, 'docs/../a.md').ok).toBe(true)
  })
  it('rejects escapes', () => {
    expect(resolvePathAgainstRoots(root, '../outside').ok).toBe(false)
    expect(resolvePathAgainstRoots(root, 'C:/Windows').ok).toBe(false)
  })

  it('rejects Win32 alias segments and reserved device names', () => {
    for (const bad of [
      '.. ',
      'sub/.. /outside',
      '. ',
      'foo.',
      'foo ',
      'NUL',
      'nested/CON.txt',
      'COM1.log',
      'a:b',
      'file\0name',
    ]) {
      expect(resolvePathAgainstRoots(root, bad).ok, bad).toBe(false)
    }
    expect(resolvePathAgainstRoots(root, 'normal.name').ok).toBe(true)
  })

  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('rejects symlinks that point outside the workspace root', () => {
    const base = mkdtempSync(join(tmpdir(), 'waw-fence-'))
    dirs.push(base)
    const ws = join(base, 'ws')
    const outside = join(base, 'outside')
    mkdirSync(ws)
    mkdirSync(outside)
    writeFileSync(join(outside, 'secret.txt'), 'secret')
    symlinkSync(outside, join(ws, 'out'), process.platform === 'win32' ? 'junction' : 'dir')

    expect(resolvePathAgainstRoots(ws, 'out/secret.txt').ok).toBe(false)
    expect(resolvePathAgainstRoots(ws, 'out/new.txt').ok).toBe(false)
    // A path that stays inside the workspace is still accepted.
    expect(resolvePathAgainstRoots(ws, 'inside.txt').ok).toBe(true)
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
