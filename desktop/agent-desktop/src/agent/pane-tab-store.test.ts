import { beforeEach, describe, expect, it } from 'vitest'
import {
  isPaneTab,
  requestPaneTab,
  resetPaneTabs,
  resolveSidePaneTab,
  setSidePaneTab,
  sidePaneTab,
} from './pane-tab-store'

const PANE = 'pane:waw.browser:browser'

describe('isPaneTab', () => {
  it('accepts a namespaced pane id only', () => {
    expect(isPaneTab(PANE)).toBe(true)
    expect(isPaneTab('design')).toBe(false)
    expect(isPaneTab('feed')).toBe(false)
    expect(isPaneTab('pane:')).toBe(false)
    expect(isPaneTab('pane:has space')).toBe(false)
    expect(isPaneTab(`pane:${'x'.repeat(300)}`)).toBe(false)
    expect(isPaneTab(null)).toBe(false)
  })
})

describe('resolveSidePaneTab', () => {
  const base = { stored: null, hasTree: false, hasItems: false, panes: [] as string[] }

  it('keeps a stored built-in tab while it is available', () => {
    expect(resolveSidePaneTab({ ...base, stored: 'design', hasTree: true })).toBe('design')
    expect(resolveSidePaneTab({ ...base, stored: 'feed' })).toBe('feed')
  })

  it('drops a stored design tab when the tree is gone', () => {
    expect(resolveSidePaneTab({ ...base, stored: 'design', hasItems: true })).toBe('feed')
  })

  it('keeps a stored plugin tab while the plugin is registered', () => {
    expect(resolveSidePaneTab({ ...base, stored: PANE, panes: [PANE] })).toBe(PANE)
  })

  it('falls back when the plugin tab disappeared', () => {
    expect(resolveSidePaneTab({ ...base, stored: PANE, hasTree: true })).toBe('design')
    expect(resolveSidePaneTab({ ...base, stored: PANE, hasItems: true })).toBe('feed')
    expect(resolveSidePaneTab({ ...base, stored: PANE, panes: ['pane:other:x'] })).toBe('feed')
  })

  it('follows content when there is no stored choice', () => {
    expect(resolveSidePaneTab({ ...base, hasTree: true })).toBe('design')
    expect(resolveSidePaneTab({ ...base, hasItems: true })).toBe('feed')
    expect(resolveSidePaneTab(base)).toBe('feed')
  })

  it('never mounts a plugin pane for a fresh rail', () => {
    // The dock's 任务与汇报 button, its command and /explore all open the rail
    // without naming a tab; the resting feed must win over a registered pane.
    expect(resolveSidePaneTab({ ...base, panes: [PANE] })).toBe('feed')
  })
})

describe('pane tab persistence', () => {
  beforeEach(() => resetPaneTabs())

  it('remembers a choice per conversation', () => {
    setSidePaneTab('a', 'feed')
    setSidePaneTab('b', PANE)
    expect(sidePaneTab('a')).toBe('feed')
    expect(sidePaneTab('b')).toBe(PANE)
    expect(sidePaneTab('c')).toBeNull()
  })

  it('requestPaneTab opens a plugin tab', () => {
    requestPaneTab('a', PANE)
    expect(sidePaneTab('a')).toBe(PANE)
  })
})
