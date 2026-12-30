// 跨端插件日志契约一致性测试：
// `tui/` 与 `desktop/agent-desktop/` 受 `scripts/check-boundaries.mjs` 约束不得互相 import 源码，
// 因此在两端各自保留逐字同构的常量枚举与接口，并在此用源码断言钉住，防止静默漂移。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const hostSource = readFileSync(
  fileURLToPath(new URL('../../../../tui/src/plugin/plugin-log.ts', import.meta.url)),
  'utf8',
)
const desktopSource = readFileSync(
  fileURLToPath(new URL('./plugin-log-store.ts', import.meta.url)),
  'utf8',
)

function extractConstArray(source: string, name: string): string[] {
  const re = new RegExp(`export const ${name}\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*as const`)
  const match = re.exec(source)
  expect(match, `missing constant array ${name}`).toBeTruthy()
  return [...match![1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!)
}

function extractInterfaceFields(source: string, name: string): string[] {
  const re = new RegExp(`export interface ${name}\\s*\\{([\\s\\S]*?)\\}`)
  const match = re.exec(source)
  expect(match, `missing interface ${name}`).toBeTruthy()
  const fields: string[] = []
  for (const rawLine of match![1]!.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('//') || line.startsWith('/*') || line.startsWith('*')) continue
    const fieldMatch = /^([A-Za-z_][A-Za-z0-9_]*\??)\s*:/.exec(line)
    if (fieldMatch) fields.push(fieldMatch[1]!)
  }
  return fields.sort()
}

describe('plugin log cross-end contract parity', () => {
  it('keeps PLUGIN_LOG_SIDES identical between host and desktop', () => {
    const host = extractConstArray(hostSource, 'PLUGIN_LOG_SIDES')
    const desktop = extractConstArray(desktopSource, 'PLUGIN_LOG_SIDES')
    expect(host.length).toBeGreaterThan(0)
    expect(desktop).toEqual(host)
  })

  it('keeps PLUGIN_LOG_LEVELS identical between host and desktop', () => {
    const host = extractConstArray(hostSource, 'PLUGIN_LOG_LEVELS')
    const desktop = extractConstArray(desktopSource, 'PLUGIN_LOG_LEVELS')
    expect(host.length).toBeGreaterThan(0)
    expect(desktop).toEqual(host)
  })

  it('keeps PLUGIN_LOG_STAGES identical between host and desktop', () => {
    const host = extractConstArray(hostSource, 'PLUGIN_LOG_STAGES')
    const desktop = extractConstArray(desktopSource, 'PLUGIN_LOG_STAGES')
    expect(host.length).toBeGreaterThan(0)
    expect(desktop).toEqual(host)
  })

  it('keeps PluginLogEntry interface fields identical between host and desktop', () => {
    const host = extractInterfaceFields(hostSource, 'PluginLogEntry')
    const desktop = extractInterfaceFields(desktopSource, 'PluginLogEntry')
    expect(host.length).toBeGreaterThan(0)
    expect(desktop).toEqual(host)
  })
})
