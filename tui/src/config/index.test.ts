import { describe, expect, it } from 'vitest'
import { loadConfig, resolveConfigDir, resolveWorkspaceRoot } from './index.js'
import { tmpdir } from 'node:os'
import { writeFileSync, mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'

describe('loadConfig', () => {
  it('applies defaults when nothing is provided', () => {
    const cfg = loadConfig({}, tmpdir())
    expect(cfg.llm.apiKey).toBeUndefined()
    expect(cfg.llm.model).toBe('gpt-4o-mini')
    expect(cfg.llm.wireFormat).toBe('openai_chat')
    expect(cfg.llm.temperature).toBe(0.7)
    expect(cfg.llm.reasoningEffort).toBe('off')
    expect(cfg.llm.contextTokens).toBe(128_000)
    expect(cfg.shellPolicy.whitelist).toEqual([])
    expect(cfg.shellPolicy.blacklist).toEqual([])
    expect(cfg.toolBlacklist).toEqual([])
  })

  it('defaults the reply style to concise and reads file / env overrides', () => {
    expect(loadConfig({}, tmpdir()).outputStyle).toBe('concise')

    const dir = join(tmpdir(), `tui-style-${Date.now()}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ outputStyle: 'cute' }))
    expect(loadConfig({}, dir).outputStyle).toBe('cute')
    // A valid env value wins over the file.
    expect(loadConfig({ WAW_OUTPUT_STYLE: 'professional' }, dir).outputStyle).toBe('professional')

    // Unknown words fall through instead of breaking boot.
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ outputStyle: 'nonsense' }))
    expect(loadConfig({}, dir).outputStyle).toBe('concise')
    expect(loadConfig({ WAW_OUTPUT_STYLE: 'nonsense' }, dir).outputStyle).toBe('concise')
  })

  it('puts skill books beside plugins.json unless WAW_TUI_SKILLS_DIR says otherwise', () => {
    const dir = tmpdir()
    expect(loadConfig({}, dir).skillsDir).toBe(join(dir, 'skills'))
    expect(loadConfig({ WAW_TUI_SKILLS_DIR: '/srv/skills' }, dir).skillsDir).toBe('/srv/skills')
  })

  it('lets config.json override shellPolicy over the defaults', () => {
    const dir = join(tmpdir(), `tui-config-${Date.now()}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({
        llm: { apiKey: 'file-key' },
        shellPolicy: { whitelist: ['ls *'], blacklist: ['rm -rf *'] },
      }),
    )
    const cfg = loadConfig({}, dir)
    expect(cfg.shellPolicy.whitelist).toEqual(['ls *'])
    expect(cfg.shellPolicy.blacklist).toEqual(['rm -rf *'])
  })

  it('reads config.json when present', () => {
    const dir = join(tmpdir(), `tui-config-${Date.now()}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({ llm: { apiKey: 'file-key', model: 'deepseek-chat', temperature: 0.2 } }),
    )
    const cfg = loadConfig({}, dir)
    expect(cfg.llm.apiKey).toBe('file-key')
    expect(cfg.llm.model).toBe('deepseek-chat')
    expect(cfg.llm.temperature).toBe(0.2)
  })

  it('lets env override config.json per field', () => {
    const dir = join(tmpdir(), `tui-config-${Date.now()}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({ llm: { apiKey: 'file-key', model: 'file-model' } }),
    )
    const cfg = loadConfig({ WAW_LLM_API_KEY: 'env-key', WAW_LLM_MODEL: 'env-model' }, dir)
    expect(cfg.llm.apiKey).toBe('env-key')
    expect(cfg.llm.model).toBe('env-model')
  })

  it('reads the reasoning dialect from env or config.json, unknown values fall back to auto', () => {
    const dir = join(tmpdir(), `tui-config-${Date.now()}`)
    mkdirSync(dir, { recursive: true })
    expect(loadConfig({}, dir).llm.reasoningDialect).toBe('auto')
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({ llm: { reasoningDialect: 'openai_chat_deepseek' } }),
    )
    expect(loadConfig({}, dir).llm.reasoningDialect).toBe('openai_chat_deepseek')
    expect(
      loadConfig({ WAW_LLM_REASONING_DIALECT: 'openai_chat_sglang' }, dir).llm.reasoningDialect,
    ).toBe('openai_chat_sglang')
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ llm: { reasoningDialect: 'bogus' } }))
    expect(loadConfig({}, dir).llm.reasoningDialect).toBe('auto')
  })

  it('leaves apiKey empty when none is configured — there is no stub flag to fall back on', () => {
    const dir = join(tmpdir(), `tui-config-${Date.now()}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ llm: { model: 'm' } }))
    const cfg = loadConfig({}, dir)
    expect(cfg.llm.apiKey).toBeUndefined()
    expect(cfg).not.toHaveProperty('stub')
  })

  it('resolves configDir from TUI_CONFIG_DIR', () => {
    expect(resolveConfigDir({ TUI_CONFIG_DIR: 'D:/cfg' })).toBe('D:/cfg')
    expect(resolveConfigDir({})).toContain('.waw')
  })
})

describe('workspace root', () => {
  it('honours WAW_WS_ROOT above everything', () => {
    expect(resolveWorkspaceRoot({ WAW_WS_ROOT: '/srv/ws' }, '/cfg')).toBe('/srv/ws')
  })

  it('keeps an installed bundle’s state beside the config, not inside the bundle', () => {
    // The bundle is replaced wholesale on every update; its `.waw` died with it,
    // which is why a plan written before an update vanished. A bundle announces
    // itself with `host-bundle.json`; anything else (a checkout, the repo's tui/)
    // still uses cwd.
    const original = process.cwd()
    const built = mkdtempSync(join(tmpdir(), 'waw-bundle-'))
    try {
      process.chdir(built)
      writeFileSync(join(built, 'host-bundle.json'), '{}')
      expect(resolveWorkspaceRoot({}, '/cfg')).toBe(join('/cfg', 'workspace'))
      expect(resolveWorkspaceRoot({ WAW_WS_ROOT: '/srv/ws' }, '/cfg')).toBe('/srv/ws')
    } finally {
      process.chdir(original)
    }
  })

  it('uses cwd outside a bundle', () => {
    const original = process.cwd()
    const plain = mkdtempSync(join(tmpdir(), 'waw-plain-'))
    try {
      process.chdir(plain)
      expect(resolveWorkspaceRoot({}, '/cfg')).toBe(plain)
    } finally {
      process.chdir(original)
    }
  })
})
