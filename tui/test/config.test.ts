// 配置解析测试：configDir 默认与覆盖、sessionsDir 推导、workspaceRoot=cwd、
// TUI_LOG_FILE 覆盖、config.json llm 段读取（含损坏降级）。
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { loadConfig, readConfigJsonLlm } from '../src/config/env.js'

const tmpRoot = mkdtempSync(path.join(tmpdir(), 'waw-tui-config-'))
afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true })
})

describe('loadConfig（独立 CLI 形态）', () => {
  it('默认：configDir=~/.waw/tui、sessionsDir 推导、workspaceRoot=cwd', () => {
    const config = loadConfig({}, 'D:/some/ws')
    expect(config.configDir).toBe(path.join(homedir(), '.waw', 'tui'))
    expect(config.sessionsDir).toBe(path.join(config.configDir, 'sessions'))
    expect(config.workspaceRoot).toBe(path.resolve('D:/some/ws'))
    expect(config.llm).toBeUndefined()
  })

  it('TUI_CONFIG_DIR 覆盖 configDir（sessionsDir/logFile 随之推导）', () => {
    const config = loadConfig({ TUI_CONFIG_DIR: 'D:/cfg/tui' }, process.cwd())
    expect(config.configDir).toBe('D:/cfg/tui')
    expect(config.sessionsDir).toBe(path.join('D:/cfg/tui', 'sessions'))
    expect(config.logFile).toBe(path.join('D:/cfg/tui', 'logs', 'tui.log'))
  })

  it('TUI_LOG_FILE 覆盖；"" 显式留空（stdout 调试）', () => {
    expect(loadConfig({ TUI_LOG_FILE: 'D:/x/y.log' }, process.cwd()).logFile).toBe('D:/x/y.log')
    expect(loadConfig({ TUI_LOG_FILE: '' }, process.cwd()).logFile).toBe('')
  })

  it('config.json 存在 llm 段时注入 config.llm', () => {
    const dir = path.join(tmpRoot, 'with-llm')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({
        llm: { apiKey: 'sk-x', model: 'gpt-test', baseUrl: 'https://api.test/v1' },
      }),
      'utf8',
    )
    const config = loadConfig({ TUI_CONFIG_DIR: dir }, process.cwd())
    expect(config.llm).toMatchObject({ apiKey: 'sk-x', model: 'gpt-test' })
  })
})

describe('readConfigJsonLlm', () => {
  it('文件缺失返回 undefined（stub 降级路径）', () => {
    expect(readConfigJsonLlm(path.join(tmpRoot, 'nope'))).toBeUndefined()
  })

  it('损坏 JSON 返回 undefined 而不抛错', () => {
    const dir = path.join(tmpRoot, 'broken')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'config.json'), '{ not json', 'utf8')
    expect(readConfigJsonLlm(dir)).toBeUndefined()
  })

  it('无 llm 段返回 undefined', () => {
    const dir = path.join(tmpRoot, 'no-llm')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ other: 1 }), 'utf8')
    expect(readConfigJsonLlm(dir)).toBeUndefined()
  })
})
