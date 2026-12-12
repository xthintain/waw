// Cross-language parity for `code::syntax`: same files, same args, whole
// CallToolResult must match. Lua is deliberately excluded here because the TS
// side uses luaparse; the native runtime falls back to the TS handler for it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { CallToolResult, ToolContext } from '../src/agent/types.js'
import { ToolRegistry } from '../src/agent/tool-registry.js'
import { applyNativeToolRuntime } from '../src/agent/tools/desktop/native-runtime.js'
import { registerDesktopCodeTools } from '../src/agent/tools/desktop/code.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-syntax-parity-'))
const client = binary ? new WawTools(binary) : null
const previousMode = process.env.WAW_TOOL_RUNTIME

afterAll(() => {
  client?.close()
  if (previousMode == null) delete process.env.WAW_TOOL_RUNTIME
  else process.env.WAW_TOOL_RUNTIME = previousMode
  rmSync(root, { recursive: true, force: true })
})

const ctx: ToolContext = {
  requestId: 'syntax-parity',
  signal: new AbortController().signal,
  workspaceRoot: root,
}

function write(rel: string, text: string): void {
  const path = join(root, rel)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text, 'utf8')
}

write('valid.rs', 'fn main() {\n    let x = 1;\n}\n')
write('bad.rs', 'fn main() { let x = ; }\n')
write('bad.go', 'package main\nfunc main() { x := }\n')
write('bad.py', 'def f(:\n  pass\n')
write('bad.ts', 'const x: number = ;\n')
write('bad.tsx', 'const x = <div>;\n')
write('bad.js', 'const x = ;\n')
write('bad.jsx', 'const x = <div>;\n')
write('bad.java', 'class X { void f() { int x = ; } }\n')
write('bad.cpp', 'int main() { int x = ; }\n')
write('bad.c', 'int main() { int x = ; }\n')
write('bad.cs', 'class X { void F() { int x = ; } }\n')
write('header.h', 'int main() { int x = ; }\n')
write('lua.lua', 'function f( end\n')
write('tree/keep.rs', 'fn ok() {}\n')
write('tree/bad.go', 'package main\nfunc main() { x := }\n')
write('tree/node_modules/skip.rs', 'fn broken( {}\n')
write('tree/.hidden/skip.rs', 'fn broken( {}\n')
write('tree/readme.txt', 'not source\n')
write('empty/readme.txt', 'not source\n')
for (let i = 0; i < 41; i++) write(`many/f${String(i).padStart(2, '0')}.rs`, 'fn ok() {}\n')

function tsCall(args: Record<string, unknown>): Promise<CallToolResult> {
  const registry = new ToolRegistry()
  registerDesktopCodeTools(registry, root)
  const handler = registry.get('code::syntax')?.handler
  if (!handler) throw new Error('missing code::syntax')
  return handler(args, ctx)
}

async function rustCall(args: Record<string, unknown>): Promise<CallToolResult> {
  if (!client) throw new Error('waw-tools binary not built')
  return client.call('code::syntax', args, { workspaceRoot: root, timeoutMs: 30_000 })
}

async function expectParity(args: Record<string, unknown>): Promise<void> {
  const [ts, rust] = await Promise.all([tsCall(args), rustCall(args)])
  expect(rust).toEqual(ts)
}

describe.skipIf(!binary)('code::syntax parity', () => {
  it('matches valid and broken files in every native grammar', async () => {
    for (const file of [
      'valid.rs',
      'bad.rs',
      'bad.go',
      'bad.py',
      'bad.ts',
      'bad.tsx',
      'bad.js',
      'bad.jsx',
      'bad.java',
      'bad.cpp',
      'bad.c',
      'bad.cs',
    ]) {
      await expectParity({ path: file })
    }
  })

  it('matches forced language, .h and directory walking', async () => {
    await expectParity({ path: 'header.h', language: 'cpp' })
    await expectParity({ path: 'tree', language: 'rust' })
    await expectParity({ path: 'tree' })
  })

  it('matches truncation and the no-supported-files payload', async () => {
    await expectParity({ path: 'many' })
    await expectParity({ path: 'empty' })
  })

  it('matches argument, path-fence and missing-path failures', async () => {
    await expectParity({})
    await expectParity({ path: 'valid.rs', language: 'cobol' })
    await expectParity({ path: '../outside' })
    await expectParity({ path: 'missing.rs' })
  })

  it('falls back to the TS handler for Lua through the native wrapper', async () => {
    process.env.WAW_TOOL_RUNTIME = 'rust'
    try {
      const registry = new ToolRegistry()
      registerDesktopCodeTools(registry, root)
      applyNativeToolRuntime(registry, client!, () => root)
      const handler = registry.get('code::syntax')?.handler
      if (!handler) throw new Error('missing code::syntax')
      const result = await handler({ path: 'lua.lua' }, ctx)
      const expected = await tsCall({ path: 'lua.lua' })
      expect(result).toEqual(expected)
    } finally {
      if (previousMode == null) delete process.env.WAW_TOOL_RUNTIME
      else process.env.WAW_TOOL_RUNTIME = previousMode
    }
  })
})
