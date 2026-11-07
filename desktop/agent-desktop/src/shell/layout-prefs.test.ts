/**
 * 分栏几何：坏数据静默回落、拖动值夹在上下限内、正文列永远留够宽度。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const memory = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => void memory.set(key, String(value)),
  removeItem: (key: string) => void memory.delete(key),
  clear: () => memory.clear(),
})

beforeEach(() => {
  memory.clear()
  vi.resetModules()
})

async function load() {
  return import('./layout-prefs')
}

describe('layout prefs', () => {
  it('falls back to defaults when nothing is stored', async () => {
    const prefs = await load()
    expect(prefs.getLayoutPrefs()).toEqual(prefs.DEFAULT_LAYOUT_PREFS)
  })

  it('falls back silently on unparseable JSON', async () => {
    memory.set('waw:desktop:layout', '{not json')
    const prefs = await load()
    expect(prefs.getLayoutPrefs()).toEqual(prefs.DEFAULT_LAYOUT_PREFS)
  })

  it('clamps stored widths into range', async () => {
    memory.set(
      'waw:desktop:layout',
      JSON.stringify({ sidebarWidth: 9000, paneWidth: -3, sidebarCollapsed: 'yes' }),
    )
    const prefs = await load()
    expect(prefs.getLayoutPrefs()).toEqual({
      sidebarWidth: prefs.SIDEBAR_MAX_WIDTH,
      paneWidth: prefs.PANE_MIN_WIDTH,
      sidebarCollapsed: false,
    })
  })

  it('persists a width and notifies subscribers', async () => {
    const prefs = await load()
    const seen: number[] = []
    prefs.subscribeLayoutPrefs(() => seen.push(prefs.getLayoutPrefs().sidebarWidth))

    prefs.setLayoutPrefs({ sidebarWidth: 300 })
    expect(prefs.getLayoutPrefs().sidebarWidth).toBe(300)
    expect(seen).toEqual([300])
    expect(JSON.parse(memory.get('waw:desktop:layout') ?? '{}').sidebarWidth).toBe(300)

    // Same value again: no emit, no write churn.
    prefs.setLayoutPrefs({ sidebarWidth: 300 })
    expect(seen).toEqual([300])
  })

  it('toggles the collapsed flag', async () => {
    const prefs = await load()
    prefs.setSidebarCollapsed(false)
    expect(prefs.toggleSidebar().sidebarCollapsed).toBe(true)
    expect(prefs.toggleSidebar().sidebarCollapsed).toBe(false)
  })

  it('keeps room for the conversation when both columns are wide', async () => {
    const prefs = await load()
    // 1100px row: a 420px sidebar would leave 680px — still allowed.
    expect(prefs.fitSidebarWidth(420, 1100)).toBe(420)
    // 600px row: 420 would leave 180px, so the minimum wins — the chat gives way.
    expect(prefs.fitSidebarWidth(420, 600)).toBe(prefs.SIDEBAR_MIN_WIDTH)

    expect(prefs.fitPaneWidth(640, 1440, 260)).toBe(640)
    expect(prefs.fitPaneWidth(640, 1000, 260)).toBe(prefs.PANE_MIN_WIDTH)
    expect(prefs.fitPaneWidth(200, 700, 260)).toBe(prefs.PANE_MIN_WIDTH)
  })
})
