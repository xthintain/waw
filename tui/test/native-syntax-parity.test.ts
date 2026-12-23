// Rust contract and regression tests for `code::syntax`, plus the end-to-end
// fallback check that Lua files route through `NATIVE_SYNTAX_FALLBACK` to the
// TS `luaparse` handler in `desktop/code.ts`.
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

afterAll(() => {
  client?.close()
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

async function rustCall(args: Record<string, unknown>): Promise<CallToolResult> {
  if (!client) throw new Error('waw-tools binary not built')
  return client.call('code::syntax', args, { workspaceRoot: root, timeoutMs: 30_000 })
}

function textOf(result: CallToolResult): string {
  const block = result.content[0]
  if (!block || block.type !== 'text') throw new Error('expected text content block')
  return block.text
}

function jsonOf(result: CallToolResult): {
  ok: boolean
  filesChecked: number
  truncated?: boolean
  error?: string
  diagnostics: Array<{
    file: string
    line: number
    column: number
    severity: string
    message: string
    source: string
    backend: string
  }>
} {
  return JSON.parse(textOf(result))
}

describe.skipIf(!binary)('Rust code::syntax contract', () => {
  it('validates and reports syntax errors across every native grammar', async () => {
    const valid = await rustCall({ path: 'valid.rs' })
    expect(valid.isError).not.toBe(true)
    expect(jsonOf(valid)).toEqual({
      ok: true,
      filesChecked: 1,
      truncated: false,
      diagnostics: [],
    })

    for (const file of [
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
      const res = await rustCall({ path: file })
      expect(res.isError, file).toBe(true)
      const payload = jsonOf(res)
      expect(payload.ok, file).toBe(false)
      expect(payload.filesChecked, file).toBe(1)
      expect(payload.diagnostics.length, file).toBeGreaterThan(0)
      expect(payload.diagnostics[0], file).toMatchObject({
        severity: 'error',
        source: 'tree-sitter',
        backend: 'parser',
      })
    }
  })

  it('supports forced language, .h as cpp, and filtered directory walking', async () => {
    const header = await rustCall({ path: 'header.h', language: 'cpp' })
    expect(header.isError).toBe(true)
    expect(jsonOf(header).filesChecked).toBe(1)
    expect(jsonOf(header).diagnostics.length).toBeGreaterThan(0)

    const rustOnly = await rustCall({ path: 'tree', language: 'rust' })
    expect(rustOnly.isError).not.toBe(true)
    expect(jsonOf(rustOnly)).toEqual({
      ok: true,
      filesChecked: 1,
      truncated: false,
      diagnostics: [],
    })

    const all = await rustCall({ path: 'tree' })
    expect(all.isError).toBe(true)
    const payload = jsonOf(all)
    expect(payload.filesChecked).toBe(2)
    expect(payload.diagnostics.every((d) => d.file.endsWith('bad.go'))).toBe(true)
    expect(payload.diagnostics.some((d) => d.file.includes('node_modules'))).toBe(false)
    expect(payload.diagnostics.some((d) => d.file.includes('.hidden'))).toBe(false)
  })

  it('truncates directories at 40 files and reports empty directories', async () => {
    const many = await rustCall({ path: 'many' })
    expect(many.isError).not.toBe(true)
    expect(jsonOf(many)).toEqual({
      ok: true,
      filesChecked: 40,
      truncated: true,
      diagnostics: [],
    })

    const empty = await rustCall({ path: 'empty' })
    expect(empty.isError).toBe(true)
    expect(jsonOf(empty)).toMatchObject({
      ok: false,
      filesChecked: 0,
      diagnostics: [],
    })
    expect(jsonOf(empty).error).toContain('no supported source files')
  })

  it('enforces argument validation, path fences and missing-path errors', async () => {
    const missingArg = await rustCall({})
    expect(missingArg.isError).toBe(true)
    expect(textOf(missingArg)).toBe('path required')

    const badLang = await rustCall({ path: 'valid.rs', language: 'cobol' })
    expect(badLang.isError).toBe(true)
    expect(textOf(badLang)).toContain('unsupported language: cobol')

    const escape = await rustCall({ path: '../outside' })
    expect(escape.isError).toBe(true)
    expect(textOf(escape)).toContain('path escapes workspace root')

    const missingFile = await rustCall({ path: 'missing.rs' })
    expect(missingFile.isError).toBe(true)
    expect(textOf(missingFile)).toContain('ENOENT')
  })

  it('falls back to the TS luaparse handler for Lua through the native wrapper', async () => {
    const registry = new ToolRegistry()
    registerDesktopCodeTools(registry, root)
    const directTs = await registry.get('code::syntax')!.handler({ path: 'lua.lua' }, ctx)
    expect(directTs.isError).toBe(true)
    const directPayload = jsonOf(directTs)
    expect(directPayload.ok).toBe(false)
    expect(directPayload.diagnostics.some((d) => d.source === 'luaparse')).toBe(true)

    let sawFallbackMarker = false
    const spyClient = {
      available: () => client!.available(),
      unavailableReason: () => client!.unavailableReason(),
      call: async (
        name: string,
        args: Record<string, unknown>,
        opts: Parameters<NonNullable<typeof client>['call']>[2],
      ) => {
        const res = await client!.call(name, args, opts)
        if (
          name === 'code::syntax' &&
          res.content[0]?.type === 'text' &&
          res.content[0].text === '__waw_native_syntax_ts_fallback__'
        ) {
          sawFallbackMarker = true
        }
        return res
      },
    }
    applyNativeToolRuntime(registry, spyClient, () => root)
    const wrapped = await registry.get('code::syntax')!.handler({ path: 'lua.lua' }, ctx)
    expect(sawFallbackMarker).toBe(true)
    expect(wrapped).toEqual(directTs)
  })
})
