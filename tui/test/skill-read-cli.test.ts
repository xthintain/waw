/**
 * `skill::read` in the DEFAULT (CLI) composition.
 *
 * It used to be registered only for the desktop surface, while the prompt index
 * advertised installed books in every mode — so a plain `waw` told the model
 * to read a book and then had no tool to read it with. This pins the fix, and
 * with it the end-to-end path a stage book takes: seeded at boot, listed in the
 * index, opened by id.
 */
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from '../src/config/index.js'
import { createComposition } from '../src/agent/composition.js'
import {
  ensureBuiltinSkillBooks,
  resolveBuiltinSkillsSource,
} from '../src/plugin-hub/skill-book/index.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'
import type { CallToolResult, ToolContext } from '../src/agent/types.js'

const binary = resolveWawToolsBinary()
let nativeTools: WawTools | undefined

beforeAll(() => {
  if (binary) nativeTools = new WawTools(binary)
})

afterAll(async () => {
  await nativeTools?.close()
})

function text(res: CallToolResult): string {
  const first = res.content[0]
  return first && first.type === 'text' ? first.text : ''
}

describe('skill::read in CLI mode', () => {
  it.skipIf(!binary)('reads a shipped stage book from the skills dir', async () => {
    const source = resolveBuiltinSkillsSource()
    if (!source) throw new Error('the repo must ship tui/skills')

    const dir = mkdtempSync(join(tmpdir(), 'waw-skill-cli-'))
    const configDir = join(dir, '.waw')
    mkdirSync(configDir, { recursive: true })
    const skillsDir = join(configDir, 'skills')
    const storePath = join(configDir, 'plugins.json')
    ensureBuiltinSkillBooks({ skillsDir, storePath, sourceDir: source })

    const base = loadConfig()
    const cfg = {
      ...base,
      workspaceRoot: dir,
      configDir,
      skillsDir,
      plugins: { ...base.plugins, storePath, servers: [], autoLoad: [] },
    }
    const c = createComposition(cfg, { mode: 'cli', ...(nativeTools ? { nativeTools } : {}) })

    // Both halves of the method's promise exist in this composition.
    expect(c.registry.get('skill::read')).toBeDefined()
    expect(c.registry.get('cmd::plan::create')).toBeDefined()

    const ctx: ToolContext = {
      requestId: 'test',
      signal: new AbortController().signal,
      workspaceRoot: dir,
    }
    const res = await c.executor.call('skill::read', { id: 'waw-stage-locate' }, ctx)
    expect(res.isError).toBeFalsy()
    expect(text(res)).toContain('# 阶段一：定位')

    // A typo'd id is actionable: the error names the available book ids.
    const unknown = await c.executor.call('skill::read', { id: 'waw-workflo' }, ctx)
    expect(unknown.isError).toBe(true)
    expect(text(unknown)).toContain('可用 skill id')
    expect(text(unknown)).toContain('waw-workflow')
  })

  it.skipIf(!binary)('refuses an unknown book id with a readable error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-skill-cli-'))
    const configDir = join(dir, '.waw')
    mkdirSync(configDir, { recursive: true })
    const base = loadConfig()
    const cfg = {
      ...base,
      workspaceRoot: dir,
      configDir,
      skillsDir: join(configDir, 'skills'),
      plugins: {
        ...base.plugins,
        storePath: join(configDir, 'plugins.json'),
        servers: [],
        autoLoad: [],
      },
    }
    const c = createComposition(cfg, { mode: 'cli', ...(nativeTools ? { nativeTools } : {}) })
    const ctx: ToolContext = {
      requestId: 'test',
      signal: new AbortController().signal,
      workspaceRoot: dir,
    }
    const res = await c.executor.call('skill::read', { id: 'no-such-book' }, ctx)
    expect(res.isError).toBe(true)
    expect(text(res)).toContain('no-such-book')
  })
})
