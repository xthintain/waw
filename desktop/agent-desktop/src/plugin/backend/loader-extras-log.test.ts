import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getPluginLogs, resetPluginLogsForTest } from '../plugin-log-store'
import { removePlugin } from '../registry'
import { createDesktopExtras, removeDesktopExtras, type DesktopExtras } from './extras'
import type { PluginHost } from './host'
import { loadPlugins, type PluginFactory, type PluginSource } from './loader'
import type { BackgroundSelection } from '../types'

function createMockHost(): PluginHost {
  return {
    mount: vi.fn(),
    status: vi.fn(),
    unmount: vi.fn(),
    open: vi.fn(),
    close: vi.fn(),
    closeOf: (_uiId) => () => {},
  }
}

const TRACKED_PLUGIN_IDS = [
  'wallpaper',
  'off-plugin',
  'import-fail',
  'no-default',
  'factory-fail',
  'mount-fail',
  'slash-plugin',
  'teardown-fail',
  'other-plugin',
  'extras-plugin',
]

beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  resetPluginLogsForTest()
  for (const id of TRACKED_PLUGIN_IDS) {
    removePlugin(id)
  }
  vi.restoreAllMocks()
})

describe('loader and extras instrumentation', () => {
  it('logs import/eval/mount/extras and never leaks base64 data URLs or secret defaults', async () => {
    const bigDataUrl = `data:image/png;base64,${'A'.repeat(240)}`
    const secretDefault = 'super-secret-api-key-value-12345'
    let selectedBg: BackgroundSelection | null = null
    const host = createMockHost()

    const source: PluginSource = {
      list: () => ['wallpaper', 'core-manager'],
      import: async (name) => {
        if (name === 'wallpaper') {
          const factory: PluginFactory = (rawApi) => {
            const api = rawApi as typeof rawApi & DesktopExtras
            api.backgrounds.add([
              {
                id: 'dawn-1',
                label: 'Dawn',
                url: bigDataUrl,
                previewUrl: bigDataUrl,
                fit: 'cover',
              },
            ])
            api.command({ id: 'wp.next', label: '下一张壁纸', run: () => {} })
            api.settingsSection({
              title: '壁纸设置',
              fields: [
                {
                  id: 'apiKey',
                  kind: 'input',
                  label: 'Key',
                  secret: true,
                  default: secretDefault,
                },
              ],
            })
            api.mount({
              uiId: 'wp-ui',
              plugin: 'wallpaper',
              title: '壁纸',
              slot: 'panel',
              edge: 'left',
              key: 'wp',
              lifecycle: 'ready',
              render: () => null,
            })
            api.unmount('wp-ui')
          }
          return { default: factory }
        }
        return {}
      },
    }

    const result = await loadPlugins({
      source,
      host,
      servers: () => [],
      addServer: async () => ({ ok: true }),
      extras: (name) =>
        createDesktopExtras(name, {
          getBackground: () => selectedBg,
          setBackground: (next) => {
            selectedBg = next
          },
        }),
      removeExtras: removeDesktopExtras,
    })

    expect(result.loaded).toEqual(['wallpaper'])
    const logs = getPluginLogs()
    const stages = logs.map((l) => l.stage)
    expect(stages).toContain('discover')
    expect(stages).toContain('import')
    expect(stages).toContain('eval')
    expect(stages).toContain('mount')
    expect(stages).toContain('extras')

    const discoverLog = logs.find((l) => l.stage === 'discover')
    expect(discoverLog?.detail).toContain('core-manager')

    const importLog = logs.find((l) => l.stage === 'import' && l.plugin === 'wallpaper')
    expect(importLog?.durationMs).toBeTypeOf('number')

    const evalLog = logs.find((l) => l.stage === 'eval' && l.plugin === 'wallpaper')
    expect(evalLog?.durationMs).toBeTypeOf('number')

    const mountComplete = logs.find(
      (l) => l.stage === 'mount' && l.level === 'info' && l.plugin === 'wallpaper',
    )
    expect(mountComplete?.message).toBe('UI 插件加载完成')
    expect(mountComplete?.durationMs).toBeTypeOf('number')

    const bgLog = logs.find(
      (l) => l.stage === 'extras' && l.plugin === 'wallpaper' && l.message.includes('注册壁纸资源'),
    )
    expect(bgLog?.detail).toContain('dawn-1')

    const settingsLog = logs.find(
      (l) => l.stage === 'extras' && l.plugin === 'wallpaper' && l.message.includes('注册设置分区'),
    )
    expect(settingsLog?.detail).toContain('apiKey')

    const serialized = JSON.stringify(logs)
    expect(serialized).not.toContain('data:image/png;base64')
    expect(serialized).not.toContain('AAAA')
    expect(serialized).not.toContain(secretDefault)
  })

  it('logs skipped disabled plugins during discover without importing them', async () => {
    const importSpy = vi.fn()
    const result = await loadPlugins({
      source: {
        list: () => ['off-plugin'],
        import: importSpy,
      },
      disabled: ['off-plugin'],
      host: createMockHost(),
      servers: () => [],
      addServer: async () => ({ ok: true }),
    })

    expect(result.disabled).toEqual(['off-plugin'])
    expect(importSpy).not.toHaveBeenCalled()
    expect(
      getPluginLogs().some(
        (l) =>
          l.stage === 'discover' &&
          l.level === 'info' &&
          l.plugin === 'off-plugin' &&
          l.message === '跳过已禁用插件',
      ),
    ).toBe(true)
  })

  it('records error stage and stack for import failure, missing default export, factory throw, and mount throw', async () => {
    const host = createMockHost()
    vi.mocked(host.mount).mockImplementation(() => {
      throw new Error('mount exploded')
    })

    const source: PluginSource = {
      list: () => ['import-fail', 'no-default', 'factory-fail', 'mount-fail'],
      import: async (name) => {
        if (name === 'import-fail') throw new Error('network boom')
        if (name === 'no-default') return {}
        if (name === 'factory-fail') {
          return {
            default: () => {
              throw new Error('factory boom')
            },
          }
        }
        return {
          default: (api) => {
            api.mount({
              uiId: 'm1',
              plugin: 'mount-fail',
              title: 'M1',
              slot: 'panel',
              edge: 'left',
              key: 'm1',
              lifecycle: 'ready',
              render: () => null,
            })
          },
        }
      },
    }

    const result = await loadPlugins({
      source,
      host,
      servers: () => [],
      addServer: async () => ({ ok: true }),
    })

    expect(result.failed.map((f) => f.name)).toEqual([
      'import-fail',
      'no-default',
      'factory-fail',
      'mount-fail',
    ])

    const logs = getPluginLogs()
    const importErr = logs.find((l) => l.plugin === 'import-fail' && l.level === 'error')
    expect(importErr?.stage).toBe('import')
    expect(importErr?.message).toContain('network boom')
    expect(importErr?.detail).toContain('Error: network boom')

    const noDefaultErr = logs.find((l) => l.plugin === 'no-default' && l.level === 'error')
    expect(noDefaultErr?.stage).toBe('eval')
    expect(noDefaultErr?.message).toContain('no default export')
    expect(noDefaultErr?.detail).toBeTruthy()

    const factoryErr = logs.find((l) => l.plugin === 'factory-fail' && l.level === 'error')
    expect(factoryErr?.stage).toBe('eval')
    expect(factoryErr?.message).toContain('factory boom')
    expect(factoryErr?.detail).toContain('Error: factory boom')

    const mountErr = logs.find((l) => l.plugin === 'mount-fail' && l.level === 'error')
    expect(mountErr?.stage).toBe('mount')
    expect(mountErr?.message).toContain('mount exploded')
    expect(mountErr?.detail).toContain('Error: mount exploded')
  })

  it('logs slash export accepted and rejected counts with warn level when rejections exist', async () => {
    const result = await loadPlugins({
      source: {
        list: () => ['slash-plugin'],
        import: async () => ({
          default: () => {},
          slash: [
            { name: 'customcmd', description: 'ok', run: () => 'ok' },
            { name: 'help', description: 'clash', run: () => 'no' },
          ],
        }),
      },
      host: createMockHost(),
      servers: () => [],
      addServer: async () => ({ ok: true }),
    })

    expect(result.loaded).toEqual(['slash-plugin'])
    const slashLog = getPluginLogs().find(
      (l) => l.stage === 'eval' && l.plugin === 'slash-plugin' && l.message.includes('slash 导出'),
    )
    expect(slashLog?.level).toBe('warn')
    expect(slashLog?.message).toContain('接受 1 个')
    expect(slashLog?.message).toContain('拒绝 1 个')
    expect(slashLog?.detail).toContain('help')
  })

  it('logs control transitions (enable/disable/reload) and unload teardown warnings', async () => {
    let shouldFail = false
    const result = await loadPlugins({
      source: {
        list: () => ['teardown-fail'],
        import: async () => ({
          default: () => {
            if (shouldFail) throw new Error('reload failed')
            return () => {
              throw new Error('teardown boom')
            }
          },
        }),
      },
      host: createMockHost(),
      servers: () => [],
      addServer: async () => ({ ok: true }),
    })

    expect(await result.control.enable('missing')).toEqual({
      ok: false,
      reason: 'no plugin named "missing"',
    })
    expect(await result.control.enable('teardown-fail')).toEqual({
      ok: false,
      reason: '"teardown-fail" is already loaded',
    })
    expect(await result.control.disable('teardown-fail')).toEqual({ ok: true })
    expect(await result.control.reload('teardown-fail')).toEqual({
      ok: false,
      reason: '"teardown-fail" is off — enable loads it',
    })
    expect(await result.control.enable('teardown-fail')).toEqual({ ok: true })
    shouldFail = true
    expect((await result.control.reload('teardown-fail')).ok).toBe(false)

    const logs = getPluginLogs()
    expect(
      logs.some(
        (l) =>
          l.stage === 'unload' &&
          l.level === 'warn' &&
          l.plugin === 'teardown-fail' &&
          l.detail?.includes('teardown boom'),
      ),
    ).toBe(true)
    expect(
      logs.some((l) => l.stage === 'unload' && l.level === 'debug' && l.plugin === 'teardown-fail'),
    ).toBe(true)
    expect(
      logs.some((l) => l.stage === 'control' && l.level === 'warn' && l.plugin === 'missing'),
    ).toBe(true)
    expect(
      logs.some(
        (l) =>
          l.stage === 'control' &&
          l.level === 'info' &&
          l.plugin === 'teardown-fail' &&
          l.message === 'disable 完成',
      ),
    ).toBe(true)
    expect(
      logs.some(
        (l) =>
          l.stage === 'control' &&
          l.level === 'info' &&
          l.plugin === 'teardown-fail' &&
          l.message === 'enable 完成',
      ),
    ).toBe(true)
    expect(
      logs.some(
        (l) =>
          l.stage === 'control' &&
          l.level === 'error' &&
          l.plugin === 'teardown-fail' &&
          l.message.includes('reload 失败'),
      ),
    ).toBe(true)
  })

  it('logs extras backgrounds.remove and slash validation/conflict warnings', () => {
    let selected: BackgroundSelection | null = {
      pluginId: 'extras-plugin',
      imageId: 'bg-1',
      scrim: 'mid',
    }
    const other = createDesktopExtras('other-plugin', {
      getBackground: () => null,
      setBackground: () => {},
    })
    other.slash({ name: 'taken', description: 'owned', run: () => {} })

    const extras = createDesktopExtras('extras-plugin', {
      getBackground: () => selected,
      setBackground: (next) => {
        selected = next
      },
    })

    extras.backgrounds.add([{ id: 'bg-1', label: 'BG1', url: 'https://example.com/1.png' }])
    extras.backgrounds.remove('bg-1')
    expect(selected).toBeNull()

    extras.slash({ name: 'Bad Name!', description: 'invalid', run: () => {} })
    extras.slash({ name: 'help', description: 'builtin', run: () => {} })
    extras.slash({ name: 'taken', description: 'other', run: () => {} })
    extras.slash({ name: 'mycmd', description: 'ok', run: () => {} })
    extras.slash({ name: 'mycmd', description: 'dup', run: () => {} })

    const logs = getPluginLogs()
    expect(
      logs.some(
        (l) =>
          l.stage === 'extras' &&
          l.plugin === 'extras-plugin' &&
          l.message === '移除壁纸资源: bg-1' &&
          l.detail === '已清除当前选中壁纸',
      ),
    ).toBe(true)
    expect(
      logs.some(
        (l) => l.stage === 'extras' && l.level === 'warn' && l.message.includes('slash 名称无效'),
      ),
    ).toBe(true)
    expect(
      logs.some(
        (l) =>
          l.stage === 'extras' && l.level === 'warn' && l.message.includes('/help 与内置斜杠冲突'),
      ),
    ).toBe(true)
    expect(
      logs.some(
        (l) =>
          l.stage === 'extras' &&
          l.level === 'warn' &&
          l.message.includes('/taken 已被其他插件注册'),
      ),
    ).toBe(true)
    expect(
      logs.some(
        (l) => l.stage === 'extras' && l.level === 'info' && l.message === '注册斜杠命令 /mycmd',
      ),
    ).toBe(true)
    expect(
      logs.some(
        (l) =>
          l.stage === 'extras' && l.level === 'debug' && l.message === '/mycmd 重复注册，已跳过',
      ),
    ).toBe(true)
  })
})
