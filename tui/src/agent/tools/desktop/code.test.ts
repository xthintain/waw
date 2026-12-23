import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ToolRegistry } from '../../tool-registry.js'
import type { CallToolResult, ToolContext } from '../../types.js'
import { registerDesktopCodeTools } from './code.js'

function text(res: CallToolResult): string {
  const first = res.content[0]
  return first && first.type === 'text' ? first.text : ''
}

function makeCtx(workspaceRoot: string): ToolContext {
  return {
    requestId: 't',
    signal: new AbortController().signal,
    workspaceRoot,
  }
}

const dirs: string[] = []

async function makeRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'waw-desktop-code-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  while (dirs.length) {
    const dir = dirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('desktop code tools (rust-only stubs + Lua fallback)', () => {
  it('code::map returns rustOnlyResult when invoked without native runtime', async () => {
    const root = await makeRoot()
    const registry = new ToolRegistry()
    registerDesktopCodeTools(registry, root)

    const res = await registry.get('code::map')!.handler({ action: 'structure' }, makeCtx(root))
    expect(res.isError).toBe(true)
    expect(text(res)).toContain('waw-tools 原生运行时')
    expect(text(res)).toContain('code::map')
  })

  it('code::syntax returns rustOnlyResult for non-Lua files and forced languages', async () => {
    const root = await makeRoot()
    await writeFile(join(root, 'main.rs'), 'fn main() {}\n', 'utf8')
    await writeFile(join(root, 'index.ts'), 'export const x = 1\n', 'utf8')
    const registry = new ToolRegistry()
    registerDesktopCodeTools(registry, root)

    const rs = await registry.get('code::syntax')!.handler({ path: 'main.rs' }, makeCtx(root))
    expect(rs.isError).toBe(true)
    expect(text(rs)).toContain('waw-tools 原生运行时')
    expect(text(rs)).toContain('code::syntax')

    const ts = await registry.get('code::syntax')!.handler({ path: 'index.ts' }, makeCtx(root))
    expect(ts.isError).toBe(true)
    expect(text(ts)).toContain('waw-tools 原生运行时')

    const forced = await registry
      .get('code::syntax')!
      .handler({ path: 'missing.rs', language: 'rust' }, makeCtx(root))
    expect(forced.isError).toBe(true)
    expect(text(forced)).toContain('waw-tools 原生运行时')
  })

  it('code::syntax parses valid and invalid Lua files via luaparse fallback', async () => {
    const root = await makeRoot()
    await writeFile(join(root, 'ok.lua'), 'local x = 1\nreturn x + 2\n', 'utf8')
    await writeFile(join(root, 'bad.lua'), 'local x =\n', 'utf8')
    const registry = new ToolRegistry()
    registerDesktopCodeTools(registry, root)

    const okRes = await registry.get('code::syntax')!.handler({ path: 'ok.lua' }, makeCtx(root))
    expect(okRes.isError).toBe(false)
    const okPayload = JSON.parse(text(okRes)) as {
      ok: boolean
      filesChecked: number
      diagnostics: unknown[]
    }
    expect(okPayload.ok).toBe(true)
    expect(okPayload.filesChecked).toBe(1)
    expect(okPayload.diagnostics).toEqual([])

    const badRes = await registry.get('code::syntax')!.handler({ path: 'bad.lua' }, makeCtx(root))
    expect(badRes.isError).toBe(true)
    const badPayload = JSON.parse(text(badRes)) as {
      ok: boolean
      filesChecked: number
      diagnostics: Array<{ source: string; backend: string; severity: string }>
    }
    expect(badPayload.ok).toBe(false)
    expect(badPayload.filesChecked).toBe(1)
    expect(badPayload.diagnostics.length).toBeGreaterThan(0)
    expect(badPayload.diagnostics[0]).toMatchObject({
      source: 'luaparse',
      backend: 'parser',
      severity: 'error',
    })
  })

  it('code::syntax returns rustOnlyResult when a directory mixes Lua and non-Lua files', async () => {
    const root = await makeRoot()
    await writeFile(join(root, 'ok.lua'), 'return 1\n', 'utf8')
    await writeFile(join(root, 'app.ts'), 'export const a = 1\n', 'utf8')
    const registry = new ToolRegistry()
    registerDesktopCodeTools(registry, root)

    const res = await registry.get('code::syntax')!.handler({ path: '.' }, makeCtx(root))
    expect(res.isError).toBe(true)
    expect(text(res)).toContain('waw-tools 原生运行时')

    const luaOnly = await registry
      .get('code::syntax')!
      .handler({ path: '.', language: 'lua' }, makeCtx(root))
    expect(luaOnly.isError).toBe(false)
    const payload = JSON.parse(text(luaOnly)) as { ok: boolean; filesChecked: number }
    expect(payload.ok).toBe(true)
    expect(payload.filesChecked).toBe(1)
  })
})
