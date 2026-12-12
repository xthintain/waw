// Cross-language parity for `code::map`. The real codemap CLI is not a
// dependency of this repo, so the test installs a fake `CODEMAP_BIN` that
// prints its argv and a few output shapes the decoder must normalize. Same
// workspace, same args, whole CallToolResult must match.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { CallToolResult, ToolContext } from '../src/agent/types.js'
import { ToolRegistry } from '../src/agent/tool-registry.js'
import { registerDesktopCodeTools } from '../src/agent/tools/desktop/code.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-code-parity-'))
let client = binary ? new WawTools(binary) : null
const originalBin = process.env.CODEMAP_BIN

afterAll(() => {
  client?.close()
  if (originalBin == null) delete process.env.CODEMAP_BIN
  else process.env.CODEMAP_BIN = originalBin
  rmSync(root, { recursive: true, force: true })
})

/** The sidecar inherits the environment at spawn, exactly like the host; a test
 * that swaps CODEMAP_BIN must start a new one. */
function restartClient(): void {
  client?.close()
  client = binary ? new WawTools(binary) : null
}

function fakeCodemap(name: string, body: string): string {
  const path = join(root, name)
  writeFileSync(path, body, 'utf8')
  chmodSync(path, 0o755)
  return path
}

const ctx: ToolContext = {
  requestId: 'code-parity',
  signal: new AbortController().signal,
  workspaceRoot: root,
}

function tsRegistry(): ToolRegistry {
  const registry = new ToolRegistry()
  registerDesktopCodeTools(registry, root)
  return registry
}

async function tsCall(
  args: Record<string, unknown>,
  signal: AbortSignal = ctx.signal,
): Promise<CallToolResult> {
  const handler = tsRegistry().get('code::map')?.handler
  if (!handler) throw new Error('missing code::map')
  return handler(args, { ...ctx, signal })
}

async function rustCall(
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<CallToolResult> {
  if (!client) throw new Error('waw-tools binary not built')
  return client.call('code::map', args, { workspaceRoot: root, signal })
}

async function expectParity(args: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
  const [ts, rust] = await Promise.all([tsCall(args, signal), rustCall(args, signal)])
  expect(rust).toEqual(ts)
}

describe.skipIf(!binary)('code::map parity', () => {
  it('passes structure args through the same shell line', async () => {
    process.env.CODEMAP_BIN = fakeCodemap(
      'fake codemap',
      [
        '#!/bin/sh',
        'printf "argv:%s\\n" "$*"',
        'printf "plain\\n"',
        'printf "red \\033[31mX\\033[0m\\r\\n"',
        'printf "escape _x0041_\\n"',
        'printf "blank\\n\\n\\nend\\n"',
      ].join('\n'),
    )
    restartClient()
    await expectParity({})
    await expectParity({ path: 'nested', depth: 1.9, only: 'ts,tsx', json: true })
    await expectParity({ path: 'dir with space', action: 'structure' })
    await expectParity({ action: 'deps', exclude: 'dist,foo,dist' })
    await expectParity({ action: 'diff', ref: 'feature' })
    await expectParity({ action: 'importers', file: 'src/a.ts', depth: 99 })
  })

  it('rejects bad arguments before spawning', async () => {
    await expectParity({ action: 'nope' })
    await expectParity({ action: 'importers' })
    await expectParity({ path: '../outside' })
  })

  it('keeps the same failure detail for a non-zero command', async () => {
    process.env.CODEMAP_BIN = fakeCodemap(
      'bad codemap',
      '#!/bin/sh\necho out\necho err >&2\nexit 7\n',
    )
    restartClient()
    await expectParity({})
  })

  it('caps a long output at the same head and tail', async () => {
    process.env.CODEMAP_BIN = fakeCodemap('long codemap', '#!/bin/sh\nyes x | head -c 80000\n')
    restartClient()
    await expectParity({})
  })

  it('decodes CLIXML the same way', async () => {
    process.env.CODEMAP_BIN = fakeCodemap(
      'clixml codemap',
      '#!/bin/sh\nprintf "#< CLIXML\\r\\n<Objs><S S=\\"x\\">red _x001B_[31m_x0041_</S></Objs>"\n',
    )
    restartClient()
    await expectParity({})
  })

  it('caps multi-byte text by UTF-16 units, not bytes', async () => {
    process.env.CODEMAP_BIN = fakeCodemap('cjk codemap', "#!/bin/sh\nyes '中' | head -c 210000\n")
    restartClient()
    await expectParity({})
  })

  it('turns an abort into the same timeout result', async () => {
    process.env.CODEMAP_BIN = fakeCodemap('slow codemap', '#!/bin/sh\nsleep 5\necho late\n')
    restartClient()
    const controller = new AbortController()
    const result = expectParity({}, controller.signal)
    setTimeout(() => controller.abort(), 150)
    await result
  })
})
