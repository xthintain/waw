// Cross-language parity for `cmd::apply_patch`. Each implementation gets its
// own copy of the fixture: a patch is destructive, so the two runs cannot share
// a workspace. Compare the whole result text and every byte left on disk.
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { delimiter } from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { CallToolResult, ToolContext } from '../src/agent/types.js'
import { ToolRegistry } from '../src/agent/tool-registry.js'
import { registerDesktopFsTools } from '../src/agent/tools/desktop/fs.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'

const binary = resolveWawToolsBinary()
const base = mkdtempSync(join(tmpdir(), 'waw-patch-parity-'))
const tsRoot = join(base, 'ts')
const rustRoot = join(base, 'rust')
const client = binary ? new WawTools(binary) : null

afterAll(() => {
  client?.close()
  rmSync(base, { recursive: true, force: true })
})

function reset(): void {
  for (const dir of [tsRoot, rustRoot]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
}

function writeFixture(files: Record<string, string | Buffer>): void {
  for (const root of [tsRoot, rustRoot]) {
    for (const [path, content] of Object.entries(files)) {
      const abs = join(root, path)
      mkdirSync(dirname(abs), { recursive: true })
      writeFileSync(abs, content)
    }
  }
}

function snapshot(root: string): Array<[string, string]> {
  const rows: Array<[string, string]> = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name)
      const rel = relative(root, abs)
      if (statSync(abs).isDirectory()) walk(abs)
      else rows.push([rel, readFileSync(abs).toString('base64')])
    }
  }
  walk(root)
  return rows.sort(([a], [b]) => a.localeCompare(b))
}

function registry(): ToolRegistry {
  const result = new ToolRegistry()
  registerDesktopFsTools(result, tsRoot)
  return result
}

function context(): ToolContext {
  return {
    requestId: 'patch-parity',
    signal: new AbortController().signal,
    workspaceRoot: tsRoot,
  }
}

function comparable(result: CallToolResult, root: string): unknown {
  const content = result.content.map((block) => {
    if (block.type !== 'text') return block
    return { ...block, text: block.text.replaceAll(root, '<root>') }
  })
  return { content, isError: result.isError === true }
}

async function run(args: Record<string, unknown>, files: Record<string, string | Buffer> = {}) {
  reset()
  writeFixture(files)
  const handler = registry().get('cmd::apply_patch')?.handler
  if (!handler) throw new Error('missing cmd::apply_patch')
  if (!client) throw new Error('waw-tools binary not built')
  const ts = await handler(args, context())
  const rust = await client.call('cmd::apply_patch', args, { workspaceRoot: rustRoot })
  return { ts, rust }
}

async function expectParity(
  args: Record<string, unknown>,
  files: Record<string, string | Buffer> = {},
) {
  const { ts, rust } = await run(args, files)
  expect(comparable(rust, rustRoot)).toEqual(comparable(ts, tsRoot))
  expect(snapshot(rustRoot)).toEqual(snapshot(tsRoot))
  if (ts.isError !== true) expect(ts.edits).toBeDefined()
}

describe.skipIf(!binary)('cmd::apply_patch parity', () => {
  beforeEach(reset)

  it('adds files from a Codex patch', async () => {
    await expectParity({
      patch: '*** Begin Patch\n*** Add File: dir/new.txt\n+hello\n+世界\n*** End Patch',
    })
  })

  it('updates a CRLF file without rewriting its line endings', async () => {
    await expectParity(
      { patch: '*** Begin Patch\n*** Update File: a.txt\n@@\n one\n-two\n+three\n*** End Patch' },
      { 'a.txt': 'one\r\ntwo\r\n' },
    )
  })

  it('deletes a file', async () => {
    await expectParity(
      { patch: '*** Begin Patch\n*** Delete File: gone.txt\n*** End Patch' },
      { 'gone.txt': 'bye\n' },
    )
  })

  it('preserves UTF-8 BOM, UTF-16LE and UTF-16BE', async () => {
    await expectParity(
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
  })

  it('applies a standard unified diff with git', async () => {
    await expectParity(
      {
        patch: '--- a/file.txt\n+++ b/file.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n',
      },
      { 'file.txt': 'one\ntwo\n' },
    )
  })

  it('strips --allow-empty and repairs literal \\n', async () => {
    await expectParity({
      patch: '*** Begin Patch\\n*** Add File: escaped.txt\\n+escaped\\n*** End Patch',
      'allow-empty': true,
    })
  })

  it('accepts the diff alias and a -p0 fallback', async () => {
    await expectParity({ diff: '*** Begin Patch\n*** Add File: alias.txt\n+alias\n*** End Patch' })
    await expectParity(
      {
        patch: '--- file.txt\n+++ file.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n',
      },
      { 'file.txt': 'one\ntwo\n' },
    )
  })

  it('reports missing and ambiguous Codex context identically', async () => {
    const missing = await run(
      { patch: '*** Begin Patch\n*** Update File: a.txt\n@@\n-no\n+yes\n*** End Patch' },
      { 'a.txt': 'a\n' },
    )
    expect(comparable(missing.rust, rustRoot)).toEqual(comparable(missing.ts, tsRoot))
    const ambiguous = await run(
      { patch: '*** Begin Patch\n*** Update File: a.txt\n@@\n a\n+b\n*** End Patch' },
      { 'a.txt': 'a\na\n' },
    )
    expect(comparable(ambiguous.rust, rustRoot)).toEqual(comparable(ambiguous.ts, tsRoot))
  })

  it('refuses a path escaping the workspace', async () => {
    await expectParity({
      patch: '*** Begin Patch\n*** Add File: ../outside.txt\n+nope\n*** End Patch',
    })
  })

  it('returns the same invalid-patch hint', async () => {
    await expectParity({ patch: 'not a patch\n' })
  })

  it('turns an abort during git apply into the same error', async () => {
    const fakeDir = mkdtempSync(join(base, 'fake-git-'))
    const fakeGit = join(fakeDir, 'git')
    writeFileSync(fakeGit, '#!/bin/sh\nexec sleep 5\n')
    chmodSync(fakeGit, 0o755)
    const originalPath = process.env.PATH
    process.env.PATH = originalPath ? `${fakeDir}${delimiter}${originalPath}` : fakeDir
    const rustClient = binary ? new WawTools(binary) : null
    try {
      reset()
      writeFixture({ 'file.txt': 'one\ntwo\n' })
      const args = {
        patch: '--- a/file.txt\n+++ b/file.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n',
      }
      const handler = registry().get('cmd::apply_patch')?.handler
      if (!handler || !rustClient) throw new Error('missing apply_patch')
      const controller = new AbortController()
      const tsPromise = handler(args, { ...context(), signal: controller.signal })
      const rustPromise = rustClient.call('cmd::apply_patch', args, {
        workspaceRoot: rustRoot,
        signal: controller.signal,
      })
      setTimeout(() => controller.abort(), 150)
      const [ts, rust] = await Promise.all([tsPromise, rustPromise])
      expect(comparable(rust, rustRoot)).toEqual(comparable(ts, tsRoot))
    } finally {
      rustClient?.close()
      if (originalPath == null) delete process.env.PATH
      else process.env.PATH = originalPath
      rmSync(fakeDir, { recursive: true, force: true })
    }
  })
})
