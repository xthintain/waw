// Rust contract and regression tests for `cmd::apply_patch`, including
// encoding preservation, GB18030 refusal, unified diff / `-p0`, disk byte
// snapshots, and `edits` ledger attachment via `applyNativeToolRuntime`.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, relative } from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { CallToolResult, ToolContext } from '../src/agent/types.js'
import { ToolRegistry } from '../src/agent/tool-registry.js'
import { registerDesktopFsTools } from '../src/agent/tools/desktop/fs.js'
import { applyNativeToolRuntime } from '../src/agent/tools/desktop/native-runtime.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'
import { writeFakeBin } from './fake-bin.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-patch-parity-'))
const client = binary ? new WawTools(binary) : null

afterAll(() => {
  client?.close()
  rmSync(root, { recursive: true, force: true })
})

function reset(): void {
  rmSync(root, { recursive: true, force: true })
  mkdirSync(root, { recursive: true })
}

function writeFixture(files: Record<string, string | Buffer>): void {
  for (const [path, content] of Object.entries(files)) {
    const abs = join(root, path)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content)
  }
}

function snapshot(dir: string): Array<[string, string]> {
  const rows: Array<[string, string]> = []
  const walk = (cur: string): void => {
    for (const name of readdirSync(cur).sort()) {
      const abs = join(cur, name)
      const rel = relative(dir, abs).replaceAll('\\', '/')
      if (statSync(abs).isDirectory()) walk(abs)
      else rows.push([rel, readFileSync(abs).toString('base64')])
    }
  }
  walk(dir)
  return rows.sort(([a], [b]) => a.localeCompare(b))
}

function textOf(result: CallToolResult): string {
  const block = result.content[0]
  if (!block || block.type !== 'text') throw new Error('expected text content block')
  return block.text
}

async function rustCall(
  args: Record<string, unknown>,
  files: Record<string, string | Buffer> = {},
  signal?: AbortSignal,
): Promise<CallToolResult> {
  reset()
  writeFixture(files)
  if (!client) throw new Error('waw-tools binary not built')
  return client.call('cmd::apply_patch', args, { workspaceRoot: root, signal })
}

function wrappedHandler(): (args: Record<string, unknown>) => Promise<CallToolResult> {
  const registry = new ToolRegistry()
  registerDesktopFsTools(registry, root)
  applyNativeToolRuntime(registry, client!, () => root)
  const handler = registry.get('cmd::apply_patch')?.handler
  if (!handler) throw new Error('missing cmd::apply_patch')
  const ctx: ToolContext = {
    requestId: 'patch-ledger',
    signal: new AbortController().signal,
    workspaceRoot: root,
  }
  return (args) => handler(args, ctx)
}

describe.skipIf(!binary)('Rust cmd::apply_patch contract', () => {
  beforeEach(reset)

  it('adds files from a Codex patch and attaches edits via native wrapper', async () => {
    const res = await wrappedHandler()({
      patch: '*** Begin Patch\n*** Add File: dir/new.txt\n+hello\n+世界\n*** End Patch',
    })
    expect(res.isError).not.toBe(true)
    expect(res.edits).toBeDefined()
    expect(res.edits?.length).toBeGreaterThan(0)
    expect(snapshot(root)).toEqual([
      ['dir/new.txt', Buffer.from('hello\n世界\n', 'utf8').toString('base64')],
    ])
  })

  it('updates a CRLF file without rewriting its line endings', async () => {
    const res = await rustCall(
      { patch: '*** Begin Patch\n*** Update File: a.txt\n@@\n one\n-two\n+three\n*** End Patch' },
      { 'a.txt': 'one\r\ntwo\r\n' },
    )
    expect(res.isError).not.toBe(true)
    expect(snapshot(root)).toEqual([
      ['a.txt', Buffer.from('one\r\nthree\r\n', 'utf8').toString('base64')],
    ])
  })

  it('deletes a file', async () => {
    const res = await rustCall(
      { patch: '*** Begin Patch\n*** Delete File: gone.txt\n*** End Patch' },
      { 'gone.txt': 'bye\n' },
    )
    expect(res.isError).not.toBe(true)
    expect(snapshot(root)).toEqual([])
  })

  it('preserves UTF-8 BOM, UTF-16LE and UTF-16BE byte-for-byte', async () => {
    const res = await rustCall(
      {
        patch:
          '*** Begin Patch\n' +
          '*** Update File: bom.txt\n@@\n-old\n+新\n' +
          '*** Update File: le.txt\n@@\n-old\n+新\n' +
          '*** Update File: be.txt\n@@\n-old\n+新\n' +
          '*** End Patch',
      },
      {
        'bom.txt': Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('old\n')]),
        'le.txt': Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('old\n', 'utf16le')]),
        'be.txt': Buffer.concat([
          Buffer.from([0xfe, 0xff]),
          Buffer.from('old\n', 'utf16le').swap16(),
        ]),
      },
    )
    expect(res.isError).not.toBe(true)
    expect(snapshot(root)).toEqual([
      [
        'be.txt',
        Buffer.concat([
          Buffer.from([0xfe, 0xff]),
          Buffer.from('新\n', 'utf16le').swap16(),
        ]).toString('base64'),
      ],
      [
        'bom.txt',
        Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('新\n')]).toString('base64'),
      ],
      [
        'le.txt',
        Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('新\n', 'utf16le')]).toString(
          'base64',
        ),
      ],
    ])
  })

  it('refuses to rewrite legacy GB18030 files', async () => {
    const rawGb18030 = Buffer.from([0xb2, 0xe2, 0xca, 0xd4, 0x0a]) // "测试\n" in GB18030/GBK
    const res = await rustCall(
      { patch: '*** Begin Patch\n*** Update File: gb.txt\n@@\n-测试\n+新\n*** End Patch' },
      { 'gb.txt': rawGb18030 },
    )
    expect(res.isError).toBe(true)
    expect(textOf(res)).toContain('GB18030')
    expect(readFileSync(join(root, 'gb.txt'))).toEqual(rawGb18030)
  })

  it('applies a standard unified diff with git', async () => {
    const res = await rustCall(
      {
        patch: '--- a/file.txt\n+++ b/file.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n',
      },
      { 'file.txt': 'one\ntwo\n' },
    )
    expect(res.isError).not.toBe(true)
    // git apply respects the host's core.autocrlf on Windows.
    expect(readdirSync(root)).toEqual(['file.txt'])
    expect(readFileSync(join(root, 'file.txt'), 'utf8').replaceAll('\r\n', '\n')).toBe(
      'one\nthree\n',
    )
  })

  it('strips --allow-empty and repairs literal \\n', async () => {
    const res = await rustCall({
      patch: '*** Begin Patch\\n*** Add File: escaped.txt\\n+escaped\\n*** End Patch',
      'allow-empty': true,
    })
    expect(res.isError).not.toBe(true)
    expect(snapshot(root)).toEqual([
      ['escaped.txt', Buffer.from('escaped\n', 'utf8').toString('base64')],
    ])
  })

  it('accepts the diff alias and a -p0 fallback', async () => {
    const alias = await rustCall({
      diff: '*** Begin Patch\n*** Add File: alias.txt\n+alias\n*** End Patch',
    })
    expect(alias.isError).not.toBe(true)
    expect(snapshot(root)).toEqual([
      ['alias.txt', Buffer.from('alias\n', 'utf8').toString('base64')],
    ])

    const p0 = await rustCall(
      {
        patch: '--- file.txt\n+++ file.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n',
      },
      { 'file.txt': 'one\ntwo\n' },
    )
    expect(p0.isError).not.toBe(true)
    // git apply respects the host's core.autocrlf on Windows.
    expect(readdirSync(root)).toEqual(['file.txt'])
    expect(readFileSync(join(root, 'file.txt'), 'utf8').replaceAll('\r\n', '\n')).toBe(
      'one\nthree\n',
    )
  })

  it('reports missing and ambiguous Codex context', async () => {
    const missing = await rustCall(
      { patch: '*** Begin Patch\n*** Update File: a.txt\n@@\n-no\n+yes\n*** End Patch' },
      { 'a.txt': 'a\n' },
    )
    expect(missing.isError).toBe(true)
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('a\n')

    const ambiguous = await rustCall(
      { patch: '*** Begin Patch\n*** Update File: a.txt\n@@\n a\n+b\n*** End Patch' },
      { 'a.txt': 'a\na\n' },
    )
    expect(ambiguous.isError).toBe(true)
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('a\na\n')
  })

  it('refuses a path escaping the workspace', async () => {
    const res = await rustCall({
      patch: '*** Begin Patch\n*** Add File: ../outside.txt\n+nope\n*** End Patch',
    })
    expect(res.isError).toBe(true)
    expect(textOf(res)).toContain('escape')
  })

  it('returns the invalid-patch hint', async () => {
    const res = await rustCall({ patch: 'not a patch\n' })
    expect(res.isError).toBe(true)
    expect(textOf(res)).toContain('cmd::apply_patch 只有 patch 一个参数')
  })

  it('turns an abort during git apply into an aborted error', async () => {
    const fakeDir = mkdtempSync(join(tmpdir(), 'waw-fake-git-'))
    writeFakeBin(fakeDir, 'git', {
      sh: '#!/bin/sh\nexec sleep 5\n',
      node: 'setTimeout(() => {}, 5000)\n',
    })
    const originalPath = process.env.PATH
    process.env.PATH = originalPath ? `${fakeDir}${delimiter}${originalPath}` : fakeDir
    const rustClient = binary ? new WawTools(binary) : null
    try {
      reset()
      writeFixture({ 'file.txt': 'one\ntwo\n' })
      const controller = new AbortController()
      const pending = rustClient!.call(
        'cmd::apply_patch',
        { patch: '--- a/file.txt\n+++ b/file.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n' },
        { workspaceRoot: root, signal: controller.signal },
      )
      setTimeout(() => controller.abort(), 150)
      const res = await pending
      expect(res.isError).toBe(true)
      expect(textOf(res)).toContain('aborted')
    } finally {
      rustClient?.close()
      if (originalPath == null) delete process.env.PATH
      else process.env.PATH = originalPath
      rmSync(fakeDir, { recursive: true, force: true })
    }
  })
})
