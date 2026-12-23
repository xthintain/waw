import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createComposition } from '../../agent/composition.js'
import { WawTools, resolveWawToolsBinary } from '../../host/native-tools/waw-tools.js'
import type { AppConfig } from '../../config/index.js'

const binary = resolveWawToolsBinary()
let nativeTools: WawTools | undefined
const dirs: string[] = []

beforeAll(() => {
  if (binary) nativeTools = new WawTools(binary)
})

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
})

afterAll(async () => {
  await nativeTools?.close()
})

function cfgFor(workspaceRoot: string): AppConfig {
  return {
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

describe.skipIf(!binary)('code-guard hooks reach a real desktop tool call', () => {
  it('reports SyntaxGuard and LineCountGuard on a written code file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-hooks-'))
    dirs.push(root)
    const c = createComposition(cfgFor(root), {
      mode: 'desktop',
      nativeTools: nativeTools!,
    })
    try {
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
    } finally {
      c.bundled.dispose()
    }
  })
})
