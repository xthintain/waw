import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { ToolRegistry } from './tool-registry.js'
import { RunToolSurface } from './tool-surface.js'
import { toolDescription } from './tool-guidance.js'
import {
  configureGuidanceStore,
  resetGuidanceStore,
  saveGuidanceOverride,
} from './tool-guidance-store.js'

const dirs: string[] = []

function configDirWith(overrides: Record<string, string> | null): string {
  const dir = mkdtempSync(join(tmpdir(), 'waw-guidance-'))
  dirs.push(dir)
  if (overrides)
    writeFileSync(join(dir, 'tool-guidance.json'), JSON.stringify({ version: 1, usage: overrides }))
  configureGuidanceStore(dir)
  return dir
}

afterEach(() => {
  resetGuidanceStore()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('toolDescription', () => {
  const readFile = {
    name: 'fs::read_file',
    description: '读取工作区内文件全文。',
    usage: '改文件前先读一次。',
    source: 'builtin' as const,
  }

  it('labels the usage half so the model can tell the two apart', () => {
    configDirWith(null)
    expect(toolDescription(readFile)).toBe('读取工作区内文件全文。\n\n用法：改文件前先读一次。')
  })

  it('uses only the paragraph it has', () => {
    configDirWith(null)
    expect(toolDescription({ name: 'misc::now', description: '返回时间', source: 'builtin' })).toBe(
      '返回时间',
    )
    expect(toolDescription({ name: 'misc::now', usage: '要时间戳时用', source: 'builtin' })).toBe(
      '要时间戳时用',
    )
  })

  it('advertises the user note in place of the definition one', async () => {
    const dir = configDirWith(null)
    await saveGuidanceOverride(dir, 'fs::read_file', '只在需要改动某文件前读它。')
    expect(toolDescription(readFile)).toBe(
      '读取工作区内文件全文。\n\n用法：只在需要改动某文件前读它。',
    )
  })

  it('gives a tool that had no note the user-written one', async () => {
    const dir = configDirWith(null)
    await saveGuidanceOverride(dir, 'misc::now', '需要当前时间做基准时取一次。')
    expect(toolDescription({ name: 'misc::now', description: '返回时间', source: 'builtin' })).toBe(
      '返回时间\n\n用法：需要当前时间做基准时取一次。',
    )
  })

  it('falls back to the definition once the override is cleared', async () => {
    const dir = configDirWith({ 'fs::read_file': '自定义' })
    await saveGuidanceOverride(dir, 'fs::read_file', '')
    expect(toolDescription(readFile)).toBe('读取工作区内文件全文。\n\n用法：改文件前先读一次。')
  })

  it('never lends a built-in override to an external tool of the same name', () => {
    configDirWith({ 'github::search': '内置时代的说明' })
    expect(
      toolDescription({
        name: 'github::search',
        description: '搜索仓库',
        usage: '需要查仓库时',
        source: 'plugin',
      }),
    ).toBe('搜索仓库\n\n用法：需要查仓库时')
  })

  it('reads a whitespace-only override as no override', () => {
    configDirWith({ 'fs::read_file': '   ' })
    expect(toolDescription(readFile)).toBe('读取工作区内文件全文。\n\n用法：改文件前先读一次。')
  })

  it('fails open to the definitions when the file is unusable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-guidance-'))
    dirs.push(dir)
    writeFileSync(join(dir, 'tool-guidance.json'), '{ not json')
    configureGuidanceStore(dir)
    expect(toolDescription(readFile)).toBe('读取工作区内文件全文。\n\n用法：改文件前先读一次。')
  })
})

describe('both serializers agree on the edit', () => {
  it('offers the edited note from the registry and the run surface', async () => {
    const dir = configDirWith(null)
    await saveGuidanceOverride(dir, 'misc::echo', '怀疑链路不通时做一次往返。')

    const registry = new ToolRegistry()
    registry.register(
      {
        name: 'misc::echo',
        description: '原样返回输入文本',
        usage: '原样返回输入文本。',
        inputSchema: { type: 'object', properties: {} },
        source: 'builtin',
      },
      async () => ({ content: [] }),
    )
    const surface = new RunToolSurface(registry)

    const expected = '原样返回输入文本\n\n用法：怀疑链路不通时做一次往返。'
    expect(registry.toOpenAiTools()[0]?.function.description).toBe(expected)
    expect(surface.toOpenAiTools()[0]?.function.description).toBe(expected)
  })
})
