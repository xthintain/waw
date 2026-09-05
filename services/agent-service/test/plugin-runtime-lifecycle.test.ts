import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  inspectCommand,
  inspectStoredPlugin,
  shouldIdleUnload,
  withDiscoveredTools,
} from '../src/business/plugin-hub/plugin-runtime-lifecycle'

describe('plugin-runtime-lifecycle', () => {
  it('idle：在途调用不关；超时且空闲则关', () => {
    const now = 1_000_000
    expect(shouldIdleUnload(now - 1000, 1, now, 15 * 60 * 1000)).toBe(false)
    expect(shouldIdleUnload(now - 16 * 60 * 1000, 0, now, 15 * 60 * 1000)).toBe(true)
    expect(shouldIdleUnload(undefined, 0, now, 15 * 60 * 1000)).toBe(true)
  })

  it('inspectCommand 检查空命令与绝对路径', () => {
    expect(inspectCommand('').ok).toBe(false)
    expect(inspectCommand('/no/such/bin/mcp-xyz').ok).toBe(false)
    expect(inspectCommand('npx').ok).toBe(true)
  })

  it('inspectStoredPlugin 检查 skill 路径', () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-inspect-'))
    mkdirSync(join(dir, 'ok'))
    writeFileSync(join(dir, 'f.md'), 'x')
    expect(
      inspectStoredPlugin({
        id: '1',
        kind: 'skill',
        name: 's',
        config: { path: join(dir, 'ok') },
        installedAt: 't',
        updatedAt: 't',
      }).ok,
    ).toBe(true)
    expect(
      inspectStoredPlugin({
        id: '2',
        kind: 'skill',
        name: 's',
        config: { path: join(dir, 'missing') },
        installedAt: 't',
        updatedAt: 't',
      }).ok,
    ).toBe(false)
  })

  it('withDiscoveredTools 写入 catalog', () => {
    const next = withDiscoveredTools({ command: 'npx' }, [{ name: 'foo', description: 'bar' }])
    expect(next.discoveredTools).toEqual([{ name: 'foo', description: 'bar' }])
  })
})
