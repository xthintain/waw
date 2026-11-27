import { mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { registerWorkspaceFsTools } from '../src/business/tools/host/workspace-fs.tools'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'

function setup(root: string) {
  const registry = new ToolRegistry()
  const settings = { peekWorkspaceRoot: () => root }
  registerWorkspaceFsTools(registry, settings as never)
  const ctx = { requestId: 'r1', signal: new AbortController().signal, sandboxRoot: root }
  return { registry, ctx }
}

const text = (r: { content: Array<{ type: string; text?: string }> }): string =>
  r.content[0] && r.content[0].type === 'text' ? (r.content[0].text ?? '') : ''

async function remove(registry: ToolRegistry, ctx: object, path: string) {
  return registry.get('fs::remove')!.handler({ path, recursive: true }, ctx as never)
}

describe('fs::remove never deletes the workspace root', () => {
  it('refuses the root with or without a trailing separator', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-fs-remove-'))
    const { registry, ctx } = setup(root)
    for (const p of [root, `${root}/`]) {
      const r = await remove(registry, ctx, p)
      expect(r.isError).toBe(true)
      expect(text(r)).toContain('cannot remove workspace root')
    }
    expect(statSync(root).isDirectory()).toBe(true)
  })

  // `d:\waw` and `D:\waw` are the same directory on Windows; a raw `===` saw two.
  it.skipIf(process.platform !== 'win32')(
    'refuses the root when the drive letter case differs',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'waw-fs-remove-'))
      const { registry, ctx } = setup(root)
      const lowerDrive = root.charAt(0).toLowerCase() + root.slice(1)
      const r = await remove(registry, ctx, lowerDrive)
      expect(r.isError).toBe(true)
      expect(text(r)).toContain('cannot remove workspace root')
      expect(statSync(root).isDirectory()).toBe(true)
    },
  )

  it('still removes a child directory', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-fs-remove-'))
    const { registry, ctx } = setup(root)
    const child = join(root, 'gone')
    mkdirSync(child)
    writeFileSync(join(child, 'a.txt'), 'x')
    const r = await remove(registry, ctx, 'gone')
    expect(r.isError).toBeFalsy()
    expect(statSync(root).isDirectory()).toBe(true)
  })
})
