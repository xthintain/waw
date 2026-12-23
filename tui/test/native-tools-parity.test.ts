// Cross-language parity for the first Rust slice.
//
// This is the test that backs the migration claim: the TS handler and the Rust
// handler are given the same workspace and the same arguments, and the whole
// CallToolResult (pretty JSON text + isError) must match. It runs against the
// real sidecar binary, not a mock, and skips only when the binary has not been
// built (`pnpm build:waw-tools`).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { CallToolResult, ToolContext } from '../src/agent/types.js'
import { ToolRegistry } from '../src/agent/tool-registry.js'
import { registerDesktopFsTools } from '../src/agent/tools/desktop/fs.js'
import { registerDesktopMiscTools } from '../src/agent/tools/desktop/misc.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-tools-parity-'))
const client = binary ? new WawTools(binary) : null

afterAll(() => {
  client?.close()
  rmSync(root, { recursive: true, force: true })
})

function tsRegistry(): ToolRegistry {
  const registry = new ToolRegistry()
  registerDesktopMiscTools(registry)
  registerDesktopFsTools(registry, root)
  return registry
}

const ctx: ToolContext = {
  requestId: 'parity',
  signal: new AbortController().signal,
  workspaceRoot: root,
}

async function tsCall(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  const handler = tsRegistry().get(name)?.handler
  if (!handler) throw new Error(`missing TS tool ${name}`)
  return handler(args, ctx)
}

async function rustCall(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  if (!client) throw new Error('waw-tools binary not built')
  return client.call(name, args, { workspaceRoot: root })
}

/** Timestamps are the one volatile field: Node and Rust can disagree by 1ms
 * on the same inode because of sub-millisecond rounding. Compare everything
 * else; `misc::now` is not parity-tested for the same reason. */
function scrubTimes(value: unknown): unknown {
  if (typeof value === 'string') {
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ? '<time>' : value
  }
  if (Array.isArray(value)) return value.map(scrubTimes)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrubTimes(item)]))
  }
  return value
}

/** list_dir order is filesystem order; sort it before comparing. */
function normalized(result: CallToolResult): CallToolResult {
  const content = result.content.map((block) => {
    if (block.type !== 'text') return block
    try {
      const value = JSON.parse(block.text) as { entries?: Array<{ name?: string }> }
      if (Array.isArray(value.entries)) {
        value.entries.sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')))
      }
      return { ...block, text: JSON.stringify(scrubTimes(value)) }
    } catch {
      return block
    }
  })
  return { content, isError: result.isError }
}

async function expectParity(name: string, args: Record<string, unknown>): Promise<void> {
  const [ts, rust] = await Promise.all([tsCall(name, args), rustCall(name, args)])
  expect(normalized(rust), name).toEqual(normalized(ts))
}

describe.skipIf(!binary)('Rust tool runtime parity', () => {
  it('matches echo / calc', async () => {
    await expectParity('misc::echo', { text: 'line 1\nline 2' })
    await expectParity('misc::calc', { a: 1, op: 'div', b: 4 })
    await expectParity('misc::calc', { a: 1, op: 'div', b: 0 })
    await expectParity('misc::calc', { a: 2, op: 'nope', b: 3 })
    await expectParity('misc::calc', { a: 1, op: 'add' })
    await expectParity('misc::calc', { a: null, op: 'add', b: 2 })
    await expectParity('misc::calc', { a: 1e21, op: 'add', b: 0 })
    await expectParity('misc::calc', { a: 1e-7, op: 'add', b: 0 })
  })

  it('matches file write / read / stat / list', async () => {
    await expectParity('fs::write_file', { path: 'nested/a.txt', content: 'hello 世界\n' })
    await expectParity('fs::read_file', { path: 'nested/a.txt' })
    await expectParity('fs::stat_path', { path: 'nested/a.txt' })
    await expectParity('fs::stat_path', { path: 'nested' })
    await expectParity('fs::list_dir', { path: 'nested' })
    await expectParity('fs::list_dir', {})
    await expectParity('fs::list_dir', { path: 3 })
  })

  it('matches ranged read_file and includeHidden list_dir', async () => {
    await expectParity('fs::write_file', {
      path: 'ranged/lines.txt',
      content: '第一行\n第二行\n第三行\n第四行\n',
    })
    await expectParity('fs::write_file', { path: 'ranged/.dot', content: 'hidden\n' })
    await expectParity('fs::read_file', { path: 'ranged/lines.txt', startLine: 2, endLine: 3 })
    await expectParity('fs::read_file', {
      path: 'ranged/lines.txt',
      startLine: 2,
      endLine: 4,
      lineNumbers: false,
    })
    await expectParity('fs::read_file', { path: 'ranged/lines.txt', lineNumbers: true })
    await expectParity('fs::read_file', { path: 'ranged/lines.txt', startLine: 20 })
    await expectParity('fs::list_dir', { path: 'ranged' })
    await expectParity('fs::list_dir', { path: 'ranged', includeHidden: true })
  })

  it('matches mkdir, then move with the source restored for the second run', async () => {
    await expectParity('fs::mkdir', { path: 'made/deep' })
    await expectParity('fs::write_file', { path: 'from.txt', content: 'x' })
    // TS moves it; put it back so Rust sees the same starting state. Run the
    // two moves sequentially: two implementations racing on one source would
    // make the loser fail for a reason unrelated to semantics.
    const ts = await tsCall('fs::move', { from: 'from.txt', to: 'moved/to.txt' })
    await tsCall('fs::write_file', { path: 'from.txt', content: 'x' })
    const rust = await rustCall('fs::move', { from: 'from.txt', to: 'moved/to.txt' })
    expect(normalized(rust)).toEqual(normalized(ts))
  })

  it('matches remove with the file restored', async () => {
    await tsCall('fs::write_file', { path: 'gone.txt', content: 'x' })
    const ts = await tsCall('fs::remove', { path: 'gone.txt' })
    await tsCall('fs::write_file', { path: 'gone.txt', content: 'x' })
    const rust = await rustCall('fs::remove', { path: 'gone.txt' })
    expect(normalized(rust)).toEqual(normalized(ts))
  })

  it('refuses a non-recursive directory remove exactly like Node', async () => {
    await tsCall('fs::mkdir', { path: 'not-a-file' })
    // Neither side deletes it; run both against the same empty directory.
    const ts = await tsCall('fs::remove', { path: 'not-a-file' })
    const rust = await rustCall('fs::remove', { path: 'not-a-file' })
    expect(normalized(rust)).toEqual(normalized(ts))
    expect(ts.isError).toBe(true)
  })

  it('matches refusal and error shapes', async () => {
    await expectParity('fs::read_file', { path: '../escape' })
    await expectParity('fs::read_file', { path: '/etc/passwd' })
    await expectParity('fs::read_file', { path: 'missing.txt' })
    await expectParity('fs::stat_path', { path: 'missing.txt' })
    await expectParity('fs::list_dir', { path: 'missing' })
    await expectParity('fs::write_file', { path: 'no-parent/a.txt', content: 'x', mkdir: false })
    await expectParity('fs::remove', { path: '.' })
    await expectParity('fs::move', { from: 'missing-a', to: 'missing-b' })
  })

  it('rejects extended Windows device names in Rust fs tools', async () => {
    const extended = [
      'CONIN$',
      'nested/CONOUT$.txt',
      'CLOCK$',
      'COM0',
      'LPT0.log',
      'COM\u00B9',
      'LPT\u00B2.txt',
    ]
    for (const bad of extended) {
      const read = await rustCall('fs::read_file', { path: bad })
      expect(read.isError, `read_file ${bad}`).toBe(true)
      expect(JSON.stringify(read), `read_file ${bad}`).toContain('path escapes workspace root')
      const write = await rustCall('fs::write_file', { path: bad, content: 'x' })
      expect(write.isError, `write_file ${bad}`).toBe(true)
      expect(JSON.stringify(write), `write_file ${bad}`).toContain('path escapes workspace root')
    }
  })
})
