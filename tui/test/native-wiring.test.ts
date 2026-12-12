// End-to-end host wiring: the composition receives a NativeToolPort and the
// registered fs handler actually calls it. The parity tests cover the sidecar
// itself; this covers the option plumbing that can silently drop the port.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createComposition } from '../src/agent/composition.js'
import type { NativeToolPort } from '../src/agent/desktop-ports/types.js'
import type { ToolContext } from '../src/agent/types.js'
import { loadConfig } from '../src/config/index.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-tools-wiring-'))
const real = binary ? new WawTools(binary) : null
const calls: string[] = []
const port: NativeToolPort | undefined = real
  ? {
      available: () => real.available(),
      unavailableReason: () => real.unavailableReason(),
      call: (name, args, opts) => {
        calls.push(name)
        return real.call(name, args, opts)
      },
    }
  : undefined

afterAll(() => {
  real?.close()
  rmSync(root, { recursive: true, force: true })
  delete process.env.WAW_TOOL_RUNTIME
})

describe.skipIf(!binary)('Rust runtime composition wiring', () => {
  it('routes fs and misc calls through the port by default', async () => {
    delete process.env.WAW_TOOL_RUNTIME
    const composition = createComposition(
      { ...loadConfig(), workspaceRoot: root },
      { mode: 'desktop', ...(port ? { nativeTools: port } : {}) },
    )
    const ctx: ToolContext = {
      requestId: 'wiring',
      signal: new AbortController().signal,
      workspaceRoot: root,
    }
    try {
      await composition.registry
        .get('fs::write_file')
        ?.handler({ path: 'wired.txt', content: 'ok' }, ctx)
      const read = await composition.registry
        .get('fs::read_file')
        ?.handler({ path: 'wired.txt' }, ctx)
      expect(read?.content[0]?.type === 'text' ? read.content[0].text : '').toContain('"ok"')
      const calc = await composition.registry
        .get('misc::calc')
        ?.handler({ a: 6, op: 'mul', b: 7 }, ctx)
      expect(calc?.content[0]?.type === 'text' ? calc.content[0].text : '').toBe('42')
      expect(calls).toContain('fs::write_file')
      expect(calls).toContain('fs::read_file')
      expect(calls).toContain('misc::calc')
    } finally {
      composition.bundled.dispose()
    }
  })
})
