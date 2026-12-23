// Rust contract and regression tests for `code::map`. The real codemap CLI is
// not a dependency of this repo, so the test installs a fake `CODEMAP_BIN` that
// prints its argv and output shapes the decoder must normalize.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { CallToolResult } from '../src/agent/types.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'
import { writeFakeBin, type FakeBinSpec } from './fake-bin.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-code-parity-'))
let client = binary ? new WawTools(binary) : null
const originalBin = process.env.CODEMAP_BIN

afterAll(() => {
  client?.close()
  if (originalBin == null) delete process.env.CODEMAP_BIN
  else process.env.CODEMAP_BIN = originalBin
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

/** The sidecar inherits the environment at spawn, exactly like the host; a test
 * that swaps CODEMAP_BIN must start a new one. */
function restartClient(): void {
  client?.close()
  client = binary ? new WawTools(binary) : null
}

function fakeCodemap(name: string, spec: FakeBinSpec): string {
  return writeFakeBin(root, name, spec)
}

async function rustCall(
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<CallToolResult> {
  if (!client) throw new Error('waw-tools binary not built')
  return client.call('code::map', args, { workspaceRoot: root, signal })
}

function textOf(result: CallToolResult): string {
  const block = result.content[0]
  if (!block || block.type !== 'text') throw new Error('expected text content block')
  return block.text
}

describe.skipIf(!binary)('Rust code::map contract', () => {
  it('passes action argv through the shell and strips ANSI / blank lines', async () => {
    process.env.CODEMAP_BIN = fakeCodemap('fake codemap', {
      sh: [
        '#!/bin/sh',
        'printf "argv:%s\\n" "$*"',
        'printf "plain\\n"',
        'printf "red \\033[31mX\\033[0m\\r\\n"',
        'printf "escape _x0041_\\n"',
        'printf "blank\\n\\n\\nend\\n"',
      ].join('\n'),
      node: String.raw`
process.stdout.write('argv:' + process.argv.slice(2).join(' ') + '\n')
process.stdout.write('plain\n')
process.stdout.write('red \x1b[31mX\x1b[0m\r\n')
process.stdout.write('escape _x0041_\n')
process.stdout.write('blank\n\n\nend\n')
`,
    })
    restartClient()

    const first = await rustCall({})
    expect(first.isError).not.toBe(true)
    const firstText = textOf(first)
    expect(firstText).toContain('--depth 4')
    expect(firstText).toContain('--exclude node_modules,dist,.git,coverage,.turbo,.codemap')
    expect(firstText).toContain('plain')
    expect(firstText).toContain('red X')
    expect(firstText).not.toContain('\x1b[31m')
    expect(firstText).not.toContain('\r')
    expect(firstText).toContain('end')

    const nested = await rustCall({ path: 'nested', depth: 1.9, only: 'ts,tsx', json: true })
    expect(nested.isError).not.toBe(true)
    const nestedText = textOf(nested)
    expect(nestedText).toContain('--depth 1')
    expect(nestedText).toContain('--only ts,tsx')
    expect(nestedText).toContain('--json')
    expect(nestedText).toContain(join(root, 'nested'))

    const spaced = await rustCall({ path: 'dir with space', action: 'structure' })
    expect(spaced.isError).not.toBe(true)
    expect(textOf(spaced)).toContain(join(root, 'dir with space'))

    const deps = await rustCall({ action: 'deps', exclude: 'dist,foo,dist' })
    expect(deps.isError).not.toBe(true)
    const depsText = textOf(deps)
    expect(depsText).toContain('--deps')
    expect(depsText).toContain('--exclude node_modules,dist,.git,coverage,.turbo,.codemap,foo')

    const diff = await rustCall({ action: 'diff', ref: 'feature' })
    expect(diff.isError).not.toBe(true)
    const diffText = textOf(diff)
    expect(diffText).toContain('--diff --ref feature')

    const importers = await rustCall({ action: 'importers', file: 'src/a.ts', depth: 99 })
    expect(importers.isError).not.toBe(true)
    const importersText = textOf(importers)
    expect(importersText).toContain('--importers src/a.ts')
    expect(importersText).toContain('--depth 32')
  })

  it('rejects bad arguments before spawning', async () => {
    const badAction = await rustCall({ action: 'nope' })
    expect(badAction.isError).toBe(true)
    expect(textOf(badAction)).toContain('invalid action: nope')

    const missingFile = await rustCall({ action: 'importers' })
    expect(missingFile.isError).toBe(true)
    expect(textOf(missingFile)).toContain('importers requires file')

    const escape = await rustCall({ path: '../outside' })
    expect(escape.isError).toBe(true)
    expect(textOf(escape)).toContain('path escapes workspace root')
  })

  it('preserves stdout and stderr detail for a non-zero exit', async () => {
    process.env.CODEMAP_BIN = fakeCodemap('bad codemap', {
      sh: '#!/bin/sh\necho out\necho err >&2\nexit 7\n',
      node: String.raw`
process.stdout.write('out\n')
process.stderr.write('err\n')
process.exit(7)
`,
    })
    restartClient()
    const res = await rustCall({})
    expect(res.isError).toBe(true)
    expect(textOf(res)).toContain('out')
    expect(textOf(res)).toContain('err')
  })

  it('caps a long output with [truncated] marker', async () => {
    process.env.CODEMAP_BIN = fakeCodemap('long codemap', {
      sh: '#!/bin/sh\nyes x | head -c 80000\n',
      node: String.raw`
process.stdout.write(Buffer.alloc(80000, 'x\n'))
`,
    })
    restartClient()
    const res = await rustCall({})
    expect(res.isError).not.toBe(true)
    const body = textOf(res)
    expect(body).toContain('[truncated]')
    expect(body.length).toBeLessThan(70_000)
  })

  it('decodes CLIXML and ANSI escapes', async () => {
    process.env.CODEMAP_BIN = fakeCodemap('clixml codemap', {
      sh: '#!/bin/sh\nprintf "#< CLIXML\\r\\n<Objs><S S=\\"x\\">red _x001B_[31m_x0041_</S></Objs>"\n',
      node: String.raw`
process.stdout.write('#< CLIXML\r\n<Objs><S S="x">red _x001B_[31m_x0041_</S></Objs>')
`,
    })
    restartClient()
    const res = await rustCall({})
    expect(res.isError).not.toBe(true)
    const body = textOf(res)
    expect(body).not.toContain('CLIXML')
    expect(body).toContain('red')
  })

  it('caps multi-byte CJK output by UTF-16 units without corrupting characters', async () => {
    process.env.CODEMAP_BIN = fakeCodemap('cjk codemap', {
      sh: "#!/bin/sh\nyes '中' | head -c 210000\n",
      node: String.raw`
const unit = Buffer.from('中\n', 'utf8')
const out = Buffer.alloc(210000)
for (let i = 0; i < out.length; i += 1) out[i] = unit[i % unit.length]
process.stdout.write(out)
`,
    })
    restartClient()
    const res = await rustCall({})
    expect(res.isError).not.toBe(true)
    const body = textOf(res)
    expect(body).toContain('[truncated]')
    expect(body).toContain('中')
    expect(body).not.toContain('\uFFFD')
    expect(body.length).toBeLessThan(70_000)
  })

  it('turns an abort into a timeout error result', async () => {
    process.env.CODEMAP_BIN = fakeCodemap('slow codemap', {
      sh: '#!/bin/sh\nsleep 5\necho late\n',
      node: String.raw`
setTimeout(() => process.stdout.write('late\n'), 5000)
`,
    })
    restartClient()
    const controller = new AbortController()
    const promise = rustCall({}, controller.signal)
    setTimeout(() => controller.abort(), 150)
    const res = await promise
    expect(res.isError).toBe(true)
    expect(textOf(res)).toBe('[timed out] codemap did not finish in 60s')
  })
})
