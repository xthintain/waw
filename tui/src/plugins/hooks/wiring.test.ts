import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createComposition } from '../../agent/composition.js'
import type { AppConfig } from '../../config/index.js'

const dirs: string[] = []

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
})

function cfgFor(workspaceRoot: string): AppConfig {
  return {
    stub: false,
    configDir: join(workspaceRoot, '.waw'),
    workspaceRoot,
    skillsDir: join(workspaceRoot, 'skills'),
    llm: {
      provider: 'openai',
      model: 'stub',
      baseUrl: '',
      apiKey: '',
      wireFormat: 'openai_chat',
      temperature: 0,
      reasoningEffort: 'off',
      contextTokens: 128_000,
    },
    shellPolicy: { whitelist: [], blacklist: [] },
    toolBlacklist: [],
    tasks: { foregroundMs: 120_000, maxMs: 1_800_000 },
    plugins: {
      storePath: join(workspaceRoot, 'plugins.json'),
      autoLoad: [],
      servers: [],
      disabledPlugins: [],
    },
  } as AppConfig
}

function callCtx(workspaceRoot: string) {
  return {
    requestId: 'probe',
    signal: new AbortController().signal,
    workspaceRoot,
  }
}

describe('code-guard hooks reach a real desktop tool call', () => {
  it('reports SyntaxGuard and LineCountGuard on a written code file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-hooks-'))
    dirs.push(root)
    const c = createComposition(cfgFor(root), { mode: 'desktop' })
    const res = await c.executor.call(
      'fs::write_file',
      { path: 'broken.ts', content: 'const a = (1\n' },
      callCtx(root),
    )
    expect(res.isError).toBeFalsy()
    expect(res.hooks?.map((h) => h.pluginId).sort()).toEqual([
      'hook:line-count-guard',
      'hook:syntax-guard',
    ])
    const syntax = res.hooks?.find((h) => h.pluginId === 'hook:syntax-guard')
    expect(syntax?.status).toBe('fail')
    expect(syntax?.inject).toBe(true)
  })
})
