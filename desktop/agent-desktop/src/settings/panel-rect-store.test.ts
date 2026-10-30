/**
 * 面板几何的持久化：坏数据必须静默回落，旧尺寸必须按当前视口夹紧。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clampPanelRect, defaultPanelRect } from './panel-geometry'
import { PANEL_RECT_STORAGE_KEY, loadPanelRect, savePanelRect } from './panel-rect-store'

const memory = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => void memory.set(key, String(value)),
  removeItem: (key: string) => void memory.delete(key),
  clear: () => memory.clear(),
})

const VIEW = { width: 1440, height: 900 }

beforeEach(() => memory.clear())

describe('panel rect storage', () => {
  it('round-trips a saved rect', () => {
    const rect = { x: 120, y: 80, width: 900, height: 640 }
    savePanelRect(rect)
    expect(loadPanelRect(VIEW)).toEqual(rect)
  })

  it('falls back to the default when nothing is stored', () => {
    expect(loadPanelRect(VIEW)).toEqual(defaultPanelRect(VIEW))
  })

  it('falls back on unparseable JSON', () => {
    memory.set(PANEL_RECT_STORAGE_KEY, '{not json')
    expect(loadPanelRect(VIEW)).toEqual(defaultPanelRect(VIEW))
  })

  it('falls back when a field is missing or not a number', () => {
    memory.set(PANEL_RECT_STORAGE_KEY, JSON.stringify({ x: 10, y: 10, width: 600 }))
    expect(loadPanelRect(VIEW)).toEqual(defaultPanelRect(VIEW))
    memory.set(PANEL_RECT_STORAGE_KEY, JSON.stringify({ x: 10, y: 10, width: '600', height: 400 }))
    expect(loadPanelRect(VIEW)).toEqual(defaultPanelRect(VIEW))
  })

  it('clamps a rect saved on a larger screen to the current viewport', () => {
    memory.set(
      PANEL_RECT_STORAGE_KEY,
      JSON.stringify({ x: 2000, y: 1200, width: 2000, height: 1200 }),
    )
    const loaded = loadPanelRect({ width: 1000, height: 700 })
    expect(loaded).toEqual(
      clampPanelRect({ x: 2000, y: 1200, width: 2000, height: 1200 }, { width: 1000, height: 700 }),
    )
    expect(loaded.x).toBeGreaterThanOrEqual(16)
    expect(loaded.width).toBeLessThanOrEqual(1000 - 32)
  })
})
