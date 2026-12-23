// Rust contract and regression tests for `skill::read`: the control plane
// passes resolved skill metadata via `host`, and Rust owns the fenced file read.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { CallToolResult } from '../src/agent/types.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-tools-skill-parity-'))
const skillsDir = join(root, 'skills')
const outsideDir = join(root, 'outside-book')
const bookDir = join(skillsDir, 'demo')
const escapeLink = join(skillsDir, 'escape')
mkdirSync(join(bookDir, 'references'), { recursive: true })
mkdirSync(join(bookDir, '.edited'), { recursive: true })
mkdirSync(outsideDir, { recursive: true })
writeFileSync(join(bookDir, 'SKILL.md'), 'shipped\n')
writeFileSync(join(bookDir, '.edited', 'SKILL.md'), 'edited 😀 text\n')
writeFileSync(join(bookDir, 'references', 'forms.md'), 'forms\n')
writeFileSync(join(outsideDir, 'SKILL.md'), 'leaked\n')
symlinkSync(outsideDir, escapeLink, process.platform === 'win32' ? 'junction' : 'dir')

const client = binary ? new WawTools(binary) : null
afterAll(() => {
  client?.close()
  rmSync(root, { recursive: true, force: true })
})

function hostFor(
  options: {
    enabled?: boolean
    found?: boolean
    id?: string
    name?: string
    files?: string[]
  } = {},
): Record<string, unknown> {
  const {
    enabled = true,
    found = true,
    id = 'demo',
    name = 'Demo Book',
    files = ['SKILL.md', 'references/forms.md'],
  } = options
  return {
    skillsDir,
    skill: found
      ? {
          id,
          name,
          files,
          enabled,
        }
      : null,
  }
}

async function rustRead(
  args: Record<string, unknown>,
  host: Record<string, unknown> = hostFor(),
): Promise<CallToolResult> {
  if (!client) throw new Error('waw-tools binary not built')
  return client.call('skill::read', args, { workspaceRoot: root, host })
}

function textOf(result: CallToolResult): string {
  const block = result.content[0]
  if (!block || block.type !== 'text') throw new Error('expected text content block')
  return block.text
}

function jsonOf(result: CallToolResult): Record<string, unknown> {
  return JSON.parse(textOf(result)) as Record<string, unknown>
}

describe.skipIf(!binary)('Rust skill::read contract', () => {
  it('reads the main file via .edited override and nested references directly', async () => {
    const implicitMain = await rustRead({ id: 'demo' })
    expect(implicitMain.isError).not.toBe(true)
    expect(jsonOf(implicitMain)).toEqual({
      id: 'demo',
      name: 'Demo Book',
      file: 'SKILL.md',
      content: 'edited 😀 text\n',
      truncated: false,
      files: ['SKILL.md', 'references/forms.md'],
    })

    const explicitMain = await rustRead({ id: 'demo', file: 'SKILL.md' })
    expect(explicitMain.isError).not.toBe(true)
    expect(jsonOf(explicitMain)).toEqual({
      id: 'demo',
      name: 'Demo Book',
      file: 'SKILL.md',
      content: 'edited 😀 text\n',
      truncated: false,
      files: ['SKILL.md', 'references/forms.md'],
    })

    const nested = await rustRead({ id: 'demo', file: 'references/forms.md' })
    expect(nested.isError).not.toBe(true)
    expect(jsonOf(nested)).toEqual({
      id: 'demo',
      name: 'Demo Book',
      file: 'references/forms.md',
      content: 'forms\n',
      truncated: false,
      files: ['SKILL.md', 'references/forms.md'],
    })
  })

  it('truncates by UTF-16 code units without splitting surrogate pairs', async () => {
    const short = await rustRead({ id: 'demo', maxChars: 3 })
    expect(short.isError).not.toBe(true)
    expect(jsonOf(short)).toMatchObject({ content: 'edi', truncated: true })

    // 'edited ' is 7 UTF-16 units; '😀' is 2 units (total 9). At 8, drop the emoji.
    const boundary = await rustRead({ id: 'demo', maxChars: 8 })
    expect(boundary.isError).not.toBe(true)
    expect(jsonOf(boundary)).toMatchObject({ content: 'edited ', truncated: true })

    const zero = await rustRead({ id: 'demo', maxChars: 0 })
    expect(zero.isError).not.toBe(true)
    expect(jsonOf(zero)).toMatchObject({ content: 'edited 😀 text\n', truncated: false })

    const clamped = await rustRead({ id: 'demo', maxChars: 999_999 })
    expect(clamped.isError).not.toBe(true)
    expect(jsonOf(clamped)).toMatchObject({ content: 'edited 😀 text\n', truncated: false })
  })

  it('rejects escapes, missing files, unknown/disabled books and missing id', async () => {
    const escape = await rustRead({ id: 'demo', file: '../outside' })
    expect(escape.isError).toBe(true)
    expect(textOf(escape)).toContain('非法的 skill 文件路径')

    const abs = await rustRead({ id: 'demo', file: '/etc/passwd' })
    expect(abs.isError).toBe(true)
    expect(textOf(abs)).toContain('相对路径')

    const missing = await rustRead({ id: 'demo', file: 'missing.md' })
    expect(missing.isError).toBe(true)
    expect(textOf(missing)).toContain('ENOENT')

    const unknown = await rustRead({ id: 'nope' }, hostFor({ found: false }))
    expect(unknown.isError).toBe(true)
    expect(textOf(unknown)).toContain('unknown skill: nope')

    const disabled = await rustRead({ id: 'demo' }, hostFor({ enabled: false }))
    expect(disabled.isError).toBe(true)
    expect(textOf(disabled)).toContain('disabled')

    const emptyId = await rustRead({})
    expect(emptyId.isError).toBe(true)
    expect(textOf(emptyId)).toBe('id is required')
  })

  it('rejects Win32 reserved and alias segments in file', async () => {
    for (const bad of ['CON.md', 'CONIN$', 'COM0', 'foo.', 'references/bar /a.md', 'foo:bar']) {
      const rust = await rustRead({ id: 'demo', file: bad })
      expect(rust.isError, bad).toBe(true)
      expect(textOf(rust), bad).toContain('非法的 skill 文件路径')
    }
  })

  it('refuses a symlinked/junctioned skill book escaping skillsDir', async () => {
    const rust = await rustRead(
      { id: 'escape' },
      hostFor({ id: 'escape', name: 'Escape Book', files: ['SKILL.md'], enabled: true }),
    )
    expect(rust.isError).toBe(true)
    expect(textOf(rust)).toContain('拒绝读取 skill 目录之外的路径')
  })
})
