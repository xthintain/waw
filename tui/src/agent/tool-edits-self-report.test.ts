/**
 * A tool that measured its own edit wins over the executor's guess.
 *
 * The patch tools know every file they touched and each one's delta; the
 * name-based heuristic saw one path and a total. The tool's rows are the
 * ledger's source of truth for that call.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FileEditLedger } from './file-edit-ledger.js'
import { ToolExecutor } from './tool-executor.js'
import { ToolRegistry } from './tool-registry.js'
import { RunToolSurface } from './tool-surface.js'
import { registerDesktopFsTools } from './tools/desktop/fs.js'
import { applyNativeToolRuntime } from './tools/desktop/native-runtime.js'
import { WawTools, resolveWawToolsBinary } from '../host/native-tools/waw-tools.js'
import type { CallToolResult, ToolContext } from './types.js'

const binary = resolveWawToolsBinary()
let nativeTools: WawTools | undefined
let root = ''

function ctx(): ToolContext {
  return {
    requestId: 'r1',
    signal: new AbortController().signal,
    workspaceRoot: root,
    sessionId: 'local-1',
  }
}

function fsExecutor(ledger: FileEditLedger): ToolExecutor {
  const tools = new ToolRegistry()
  registerDesktopFsTools(tools, root)
  if (!nativeTools && binary) nativeTools = new WawTools(binary)
  applyNativeToolRuntime(tools, nativeTools, () => root)
  const executor = new ToolExecutor(tools, new RunToolSurface(tools))
  executor.setEditLedger(ledger)
  return executor
}

function reportingExecutor(ledger: FileEditLedger, result: CallToolResult): ToolExecutor {
  const tools = new ToolRegistry()
  tools.register(
    { name: 'cmd::apply_patch', description: 'patch', inputSchema: { type: 'object' } },
    async () => result,
  )
  const executor = new ToolExecutor(tools, new RunToolSurface(tools))
  executor.setEditLedger(ledger)
  return executor
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'waw-self-edits-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

afterAll(async () => {
  await nativeTools?.close()
})

describe.skipIf(!binary)('the real apply_patch tool', () => {
  it('reports each file of a multi-file patch, including the deletion', async () => {
    writeFileSync(join(root, 'a.txt'), 'one\n')
    writeFileSync(join(root, 'c.txt'), 'gone\n')
    const ledger = new FileEditLedger()
    const patch = [
      '*** Begin Patch',
      '*** Update File: a.txt',
      '@@',
      '-one',
      '+two',
      '*** Add File: b.txt',
      '+x',
      '+y',
      '*** Delete File: c.txt',
      '*** End Patch',
    ].join('\n')

    const result = await fsExecutor(ledger).call('cmd::apply_patch', { patch }, ctx())

    expect(result.isError).toBeFalsy()
    expect(result.edits).toEqual([
      { path: 'a.txt', added: 1, removed: 1 },
      { path: 'b.txt', added: 2, removed: 0 },
      { path: 'c.txt', added: 0, removed: 0, unknown: true },
    ])
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('two\n')
    expect(ledger.formatMeta()).toBe(
      ['改动文件：', '  a.txt  +1 -1', '  b.txt  +2 -0', '  c.txt'].join('\n'),
    )
  })
})

describe('a tool that measured its own edits', () => {
  it('uses those rows instead of the path heuristic of the patch argument', async () => {
    const ledger = new FileEditLedger()
    const result: CallToolResult = {
      content: [{ type: 'text', text: 'ok' }],
      edits: [
        { path: 'real/one.ts', added: 4, removed: 1 },
        { path: 'real/two.ts', added: 2, removed: 0 },
      ],
    }

    await reportingExecutor(ledger, result).call(
      'cmd::apply_patch',
      { patch: '--- a/guessed.ts\n+++ b/guessed.ts\n@@ -1 +1 @@\n-a\n+b\n' },
      ctx(),
    )

    expect(ledger.formatMeta()).toBe(
      ['改动文件：', '  real/one.ts  +4 -1', '  real/two.ts  +2 -0'].join('\n'),
    )
  })

  it('keeps a reported-unknown row unknown', async () => {
    const ledger = new FileEditLedger()
    const result: CallToolResult = {
      content: [{ type: 'text', text: 'ok' }],
      edits: [{ path: 'tmp/blob.bin', added: 0, removed: 0, unknown: true }],
    }

    await reportingExecutor(ledger, result).call('cmd::apply_patch', { patch: '' }, ctx())

    expect(ledger.formatMeta()).toBe(['改动文件：', '  tmp/blob.bin'].join('\n'))
  })
})
