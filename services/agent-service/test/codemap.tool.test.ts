import { describe, expect, it } from 'vitest'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import { registerBuiltinTools } from '../src/business/tools'
import {
  buildCodemapArgv,
  createCodemapHandler,
  mergeExclude,
  registerCodemapTool,
} from '../src/business/tools/host/codemap.tool'

const ctx = { requestId: 'r1', signal: new AbortController().signal }

describe('codemap argv', () => {
  it('structure 默认 depth=4 且带默认 exclude', () => {
    const argv = buildCodemapArgv({ action: 'structure', target: '/ws' })
    expect(argv).toEqual(['--depth', '4', '--exclude', mergeExclude(), '/ws'])
  })

  it('importers 需要 file 并默认 depth=2', () => {
    const argv = buildCodemapArgv({
      action: 'importers',
      target: '/ws',
      file: 'src/a.ts',
    })
    expect(argv[0]).toBe('--importers')
    expect(argv[1]).toBe('src/a.ts')
    expect(argv).toContain('--depth')
    expect(argv).toContain('2')
  })

  it('diff 带 ref', () => {
    const argv = buildCodemapArgv({ action: 'diff', target: '/ws', ref: 'develop' })
    expect(argv.slice(0, 4)).toEqual(['--diff', '--ref', 'develop', '--exclude'])
  })
})

describe('code::map handler', () => {
  it('注册为内置工具', () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    expect(registry.get('code::map')?.definition.name).toBe('code::map')
    expect(registry.get('code::map')?.definition.category).toBe('code')
  })

  it('缺二进制报错', async () => {
    const handler = createCodemapHandler({ bin: null })
    const res = await handler({ action: 'structure' }, ctx)
    expect(res.isError).toBe(true)
    expect(res.content[0]).toMatchObject({ type: 'text' })
    if (res.content[0].type === 'text') expect(res.content[0].text).toMatch(/not found/)
  })

  it('importers 缺 file 报错', async () => {
    const handler = createCodemapHandler({
      bin: '/bin/true',
      run: async () => ({ stdout: '', stderr: '', exitCode: 0, timedOut: false, truncated: false }),
    })
    const res = await handler({ action: 'importers' }, ctx)
    expect(res.isError).toBe(true)
    if (res.content[0].type === 'text') expect(res.content[0].text).toMatch(/file/)
  })

  it('成功时把 stdout 回给模型', async () => {
    const seen: { bin: string; argv: string[]; cwd: string }[] = []
    const handler = createCodemapHandler({
      bin: '/fake/codemap',
      run: async (bin, argv, cwd) => {
        seen.push({ bin, argv, cwd })
        return {
          stdout: 'tree ok',
          stderr: '',
          exitCode: 0,
          timedOut: false,
          truncated: false,
        }
      },
    })
    const res = await handler({ action: 'deps' }, ctx)
    expect(res.isError).toBeFalsy()
    if (res.content[0].type === 'text') expect(res.content[0].text).toBe('tree ok')
    expect(seen[0]?.bin).toBe('/fake/codemap')
    expect(seen[0]?.argv[0]).toBe('--deps')
  })

  it('重复注册抛错', () => {
    const registry = new ToolRegistry()
    registerCodemapTool(registry)
    expect(() => registerCodemapTool(registry)).toThrow(/already registered/)
  })
})
