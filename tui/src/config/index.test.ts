import { describe, expect, it } from 'vitest'
import { loadConfig, resolveConfigDir } from './index.js'
import { defaultBlacklistFor } from '../agent/shell-policy.js'
import { resolveShellTarget } from '../agent/shell-target.js'
import { tmpdir } from 'node:os'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

describe('loadConfig', () => {
  it('applies defaults when nothing is provided', () => {
    const cfg = loadConfig({}, tmpdir())
    expect(cfg.stub).toBe(true)
    expect(cfg.llm.model).toBe('gpt-4o-mini')
    expect(cfg.llm.wireFormat).toBe('openai_chat')
    expect(cfg.llm.temperature).toBe(0.7)
    expect(cfg.llm.reasoningEffort).toBe('off')
    expect(cfg.llm.contextTokens).toBe(128_000)
    // shell blacklist must default to the destructive-command gate (not empty), and
    // to the gate for THIS shell family: Windows rules on a POSIX shell can never
    // match, so shipping them would pad the list without protecting anything.
    const expected = defaultBlacklistFor(resolveShellTarget({}).flavor)
    expect(cfg.shellPolicy.whitelist).toEqual([])
    expect(cfg.shellPolicy.blacklist).toEqual(expected)
    expect(cfg.shellPolicy.blacklist).not.toBe(expected) // a copy, not the constant
    expect(cfg.shellPolicy.blacklist.length).toBeGreaterThan(0)
    // Whatever the platform, recursive delete is gated — it exists on both.
    expect(cfg.shellPolicy.blacklist).toContain('rm -rf *')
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
    expect(cfg.stub).toBe(false)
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

  it('marks stub when no apiKey anywhere', () => {
    const dir = join(tmpdir(), `tui-config-${Date.now()}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ llm: { model: 'm' } }))
    expect(loadConfig({}, dir).stub).toBe(true)
  })

  it('resolves configDir from TUI_CONFIG_DIR', () => {
    expect(resolveConfigDir({ TUI_CONFIG_DIR: 'D:/cfg' })).toBe('D:/cfg')
    expect(resolveConfigDir({})).toContain('.waw')
  })
})
