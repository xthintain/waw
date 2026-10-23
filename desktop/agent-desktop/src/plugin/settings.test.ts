import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createPluginSettingsHandle,
  removePluginSettingsSubscriptions,
} from './backend/ui-controls'
import { readPluginSettings, writePluginSetting } from './registry'
import { notifySettingsChanged, subscribeSettings } from './settings-events'

function fakeStorage(failWrites = false): Storage {
  const map = new Map<string, string>()
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      if (failWrites) throw new Error('quota')
      map.set(key, value)
    },
    removeItem: (key) => void map.delete(key),
    clear: () => map.clear(),
    key: (index) => [...map.keys()][index] ?? null,
    get length() {
      return map.size
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('plugin settings under storage failure', () => {
  it('keeps a written value readable for this page load when setItem throws', () => {
    vi.stubGlobal('localStorage', fakeStorage(true))
    writePluginSetting('volatile-probe', 'on', true)
    expect(readPluginSettings('volatile-probe')).toEqual({ on: true })
  })
})

describe('settings change fan-out', () => {
  it('isolates a throwing subscriber from the others', () => {
    const seen: string[] = []
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const thrower = subscribeSettings(() => {
      throw new Error('plugin bug')
    })
    const healthy = subscribeSettings((pluginId) => seen.push(pluginId ?? 'none'))
    notifySettingsChanged('p')
    thrower()
    healthy()
    expect(seen).toEqual(['p'])
    expect(error).toHaveBeenCalled()
  })

  it('drops every subscription a plugin made when it is unloaded', () => {
    vi.stubGlobal('localStorage', fakeStorage())
    let calls = 0
    const handle = createPluginSettingsHandle('scoped-probe')
    handle.subscribe(() => {
      calls += 1
    })
    writePluginSetting('scoped-probe', 'on', true)
    expect(calls).toBe(1)

    removePluginSettingsSubscriptions('scoped-probe')
    writePluginSetting('scoped-probe', 'on', false)
    expect(calls).toBe(1)
  })
})
