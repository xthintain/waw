// Parity for `skill::read`: the TS implementation owns the hub lookup, Rust
// owns the fenced file read. The test hands both the same resolved book.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { CallToolResult, ToolContext } from '../src/agent/types.js'
import { createSkillReadHandler } from '../src/agent/tools/skill-read.js'
import type { PluginServer, ServerStatus } from '../src/plugin-hub/types.js'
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

const server = {
  id: 'demo',
  name: 'Demo Book',
  transport: 'file',
  origin: 'builtin',
  skill: { files: ['SKILL.md', 'references/forms.md'] },
} as unknown as PluginServer
const enabled = {
  id: 'demo',
  name: 'Demo Book',
  state: 'running',
  transport: 'file',
  toolCount: 0,
  pids: [],
  enabled: true,
  origin: 'builtin',
  skill: { files: ['SKILL.md', 'references/forms.md'] },
} as unknown as ServerStatus
const disabled = { ...enabled, enabled: false }

const client = binary ? new WawTools(binary) : null
afterAll(() => {
  client?.close()
  rmSync(root, { recursive: true, force: true })
})

const ctx: ToolContext = {
  requestId: 'skill-parity',
  signal: new AbortController().signal,
  workspaceRoot: root,
}

function hostFor(status: ServerStatus, found = true): Record<string, unknown> {
  return {
    skillsDir,
    skill: found
      ? {
          id: 'demo',
          name: 'Demo Book',
          files: ['SKILL.md', 'references/forms.md'],
          enabled: status.enabled !== false,
        }
      : null,
  }
}

function tsHandler(status: ServerStatus, found = true) {
  return createSkillReadHandler({
    skillsDir,
    hub: {
      listServers: () => (found ? [server] : []),
      status: () => [status],
    },
  })
}

async function compare(
  args: Record<string, unknown>,
  status: ServerStatus = enabled,
  found = true,
): Promise<void> {
  if (!client) throw new Error('waw-tools binary not built')
  const ts = await tsHandler(status, found)(args, ctx)
  const rust = await client.call('skill::read', args, {
    workspaceRoot: root,
    host: hostFor(status, found),
  })
  expect(normalized(rust), JSON.stringify(args)).toEqual(normalized(ts))
}

function normalized(result: CallToolResult): CallToolResult {
  return {
    content: result.content,
    ...(result.isError === undefined ? {} : { isError: result.isError }),
  }
}

describe.skipIf(!binary)('Rust skill::read parity', () => {
  it('matches the main file, the edited override and a nested file', async () => {
    await compare({ id: 'demo' })
    await compare({ id: 'demo', file: 'SKILL.md' })
    await compare({ id: 'demo', file: 'references/forms.md' })
  })

  it('matches UTF-16 truncation', async () => {
    await compare({ id: 'demo', maxChars: 3 })
    await compare({ id: 'demo', maxChars: 0 })
    await compare({ id: 'demo', maxChars: 999_999 })
  })

  it('matches refusal, missing and disabled paths', async () => {
    await compare({ id: 'demo', file: '../outside' })
    await compare({ id: 'demo', file: '/etc/passwd' })
    await compare({ id: 'demo', file: 'missing.md' })
    await compare({ id: 'nope' }, enabled, false)
    await compare({ id: 'demo' }, disabled)
    await compare({})
  })

  it('rejects Win32 reserved and alias segments in file', async () => {
    for (const bad of ['CON.md', 'CONIN$', 'COM0', 'foo.', 'references/bar /a.md', 'foo:bar']) {
      if (!client) throw new Error('waw-tools binary not built')
      const ts = await tsHandler(enabled, true)({ id: 'demo', file: bad }, ctx)
      const rust = await client.call(
        'skill::read',
        { id: 'demo', file: bad },
        { workspaceRoot: root, host: hostFor(enabled, true) },
      )
      expect(ts.isError, bad).toBe(true)
      expect(normalized(rust), bad).toEqual(normalized(ts))
    }
  })

  it('refuses a symlinked/junctioned skill book escaping skillsDir', async () => {
    if (!client) throw new Error('waw-tools binary not built')
    const escapeServer = {
      id: 'escape',
      name: 'Escape Book',
      transport: 'file',
      origin: 'builtin',
      skill: { files: ['SKILL.md'] },
    } as unknown as PluginServer
    const escapeStatus = {
      id: 'escape',
      name: 'Escape Book',
      state: 'running',
      transport: 'file',
      toolCount: 0,
      pids: [],
      enabled: true,
      origin: 'builtin',
      skill: { files: ['SKILL.md'] },
    } as unknown as ServerStatus
    const ts = await createSkillReadHandler({
      skillsDir,
      hub: {
        listServers: () => [escapeServer],
        status: () => [escapeStatus],
      },
    })({ id: 'escape' }, ctx)
    const rust = await client.call(
      'skill::read',
      { id: 'escape' },
      {
        workspaceRoot: root,
        host: {
          skillsDir,
          skill: { id: 'escape', name: 'Escape Book', files: ['SKILL.md'], enabled: true },
        },
      },
    )
    expect(ts.isError).toBe(true)
    expect(rust.isError).toBe(true)
    expect(JSON.stringify(ts)).toContain('拒绝读取 skill 目录之外的路径')
    expect(normalized(rust)).toEqual(normalized(ts))
  })
})
