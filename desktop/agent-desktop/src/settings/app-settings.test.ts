/**
 * `normalizeAppSettings` 只认真实生效的键：旧 JSON 里的退役键必须在下次写入时消失，
 * 非法值回落默认。
 */
import { describe, expect, it } from 'vitest'
import { DEFAULT_APP_SETTINGS, normalizeAppSettings, type AppSettings } from './app-settings'

/**
 * Stored JSON is untrusted: it may carry retired keys or wrong types, which is
 * exactly what the normalizer has to cope with — so the fixtures are loose
 * records rather than well-typed settings.
 */
function normalizeLoose(raw: Record<string, unknown>): AppSettings {
  return normalizeAppSettings(raw as Partial<AppSettings>)
}

describe('normalizeAppSettings', () => {
  it('drops retired keys instead of carrying them forward', () => {
    const next = normalizeLoose({
      appearance: 'dark',
      language: 'zh',
      workspaceRoot: '/tmp/ws',
      restoreSession: true,
      minimizeToTray: false,
      sendKey: 'enter',
      browserAutomation: true,
      shellPolicy: { whitelist: ['ls'], blacklist: [] },
    })
    expect(Object.keys(next).sort()).toEqual([
      'appearance',
      'fontFamily',
      'fontSize',
      'keybindings',
      'reasoning',
      'toolCardStyle',
      'uiZoom',
    ])
    expect(next.appearance).toBe('dark')
  })

  it('falls back for invalid values', () => {
    const next = normalizeLoose({
      appearance: 'sepia',
      reasoning: 'extreme',
      fontSize: 'huge',
      fontFamily: 'comic',
      uiZoom: Number.NaN,
      toolCardStyle: 'poster',
    })
    expect(next).toEqual(DEFAULT_APP_SETTINGS)
  })

  it('keeps valid values and clamps zoom', () => {
    const next = normalizeAppSettings({
      appearance: 'system',
      reasoning: 'high',
      fontSize: 'lg',
      fontFamily: 'mono',
      uiZoom: 99,
      toolCardStyle: 'web',
    })
    expect(next.appearance).toBe('system')
    expect(next.reasoning).toBe('high')
    expect(next.fontSize).toBe('lg')
    expect(next.fontFamily).toBe('mono')
    expect(next.uiZoom).toBeLessThan(99)
    expect(next.uiZoom).toBeGreaterThan(1)
    expect(next.toolCardStyle).toBe('web')
  })

  it('accepts the ambient tool card style', () => {
    const next = normalizeAppSettings({ toolCardStyle: 'ambient' })
    expect(next.toolCardStyle).toBe('ambient')
  })
})
