import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { writePluginSetting, removePlugin, upsertPlugin } from './registry'
import { UiSlot } from './UiSlot'
import {
  registerUiContribution,
  removePluginUi,
  resetUiContributions,
  resolveUiSlot,
} from './ui-registry'

function fakeStorage(): Storage {
  const map = new Map<string, string>()
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
    clear: () => map.clear(),
    key: (index) => [...map.keys()][index] ?? null,
    get length() {
      return map.size
    },
  }
}

const html = (id: string, children: string): string =>
  renderToStaticMarkup(createElement(UiSlot, { id }, children))

const elementHtml = (id: string, children: ReturnType<typeof createElement>): string =>
  renderToStaticMarkup(createElement(UiSlot, { id }, children))

afterEach(() => {
  resetUiContributions()
  removePlugin('p')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('UiSlot', () => {
  it('renders the default untouched when nothing is registered', () => {
    expect(elementHtml('chat', createElement('span', null, 'default'))).toBe('<span>default</span>')
  })

  it('replaces, wraps, and decorates in the documented order', () => {
    registerUiContribution({
      id: 'chat',
      pluginId: 'p',
      kind: 'before',
      render: () => 'BEFORE',
    })
    registerUiContribution({
      id: 'chat',
      pluginId: 'p',
      kind: 'after',
      render: () => 'AFTER',
    })
    registerUiContribution({
      id: 'chat',
      pluginId: 'p',
      kind: 'wrap',
      render: ({ children }) => `[${String(children)}]`,
    })
    expect(html('chat', 'D')).toBe('BEFORE[D]AFTER')
  })

  it('lets a replace ignore the default and a hide suppress everything', () => {
    registerUiContribution({
      id: 'titlebar',
      pluginId: 'p',
      kind: 'replace',
      render: () => 'CUSTOM',
    })
    expect(html('titlebar', 'DEFAULT')).toBe('CUSTOM')

    registerUiContribution({ id: 'titlebar', pluginId: 'p2', kind: 'hide' })
    expect(html('titlebar', 'DEFAULT')).toBe('')
  })

  it('orders replaces by order, then registration, and keeps the first', () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {})
    registerUiContribution({
      id: 'stage',
      pluginId: 'late',
      kind: 'replace',
      order: 100,
      render: () => 'LATE',
    })
    registerUiContribution({
      id: 'stage',
      pluginId: 'early',
      kind: 'replace',
      order: 10,
      render: () => 'EARLY',
    })
    expect(html('stage', 'D')).toBe('EARLY')
    // The smaller order wins, so following the documented fix is not a conflict.
    expect(warn).not.toHaveBeenCalled()

    // A registration that cannot win is reported, but still kept.
    registerUiContribution({
      id: 'stage',
      pluginId: 'latecomer',
      kind: 'replace',
      order: 200,
      render: () => 'LAST',
    })
    expect(html('stage', 'D')).toBe('EARLY')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('不会生效'))
  })

  it('treats a plugin re-registering its own replace as a live update', () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {})
    registerUiContribution({ id: 'stage', pluginId: 'p', kind: 'replace', render: () => 'ONE' })
    registerUiContribution({ id: 'stage', pluginId: 'p', kind: 'replace', render: () => 'TWO' })
    expect(html('stage', 'D')).toBe('TWO')
    expect(warn).not.toHaveBeenCalled()
  })

  it('nests wrappers outermost-first and unloads one plugin without touching the rest', () => {
    registerUiContribution({
      id: 'chat.log',
      pluginId: 'outer',
      kind: 'wrap',
      render: ({ children }) => createElement('div', { 'data-w': 'outer' }, children),
    })
    registerUiContribution({
      id: 'chat.log',
      pluginId: 'inner',
      kind: 'wrap',
      render: ({ children }) => createElement('span', { 'data-w': 'inner' }, children),
    })
    expect(html('chat.log', 'X')).toBe('<div data-w="outer"><span data-w="inner">X</span></div>')

    removePluginUi('outer')
    expect(html('chat.log', 'X')).toBe('<span data-w="inner">X</span>')
  })

  it('applies a contribution only while its own setting says so', () => {
    vi.stubGlobal('localStorage', fakeStorage())
    registerUiContribution({
      id: 'titlebar',
      pluginId: 'p',
      kind: 'hide',
      when: 'compact',
    })
    expect(html('titlebar', 'D')).toBe('D')

    writePluginSetting('p', 'compact', true)
    expect(html('titlebar', 'D')).toBe('')

    writePluginSetting('p', 'compact', false)
    expect(html('titlebar', 'D')).toBe('D')
  })

  it('supports equals/oneOf gates and ignores another plugin’s settings', () => {
    vi.stubGlobal('localStorage', fakeStorage())
    registerUiContribution({
      id: 'stage',
      pluginId: 'p',
      kind: 'replace',
      when: { setting: 'layout', oneOf: ['solo', 'compact'] },
      render: () => 'GATED',
    })
    registerUiContribution({
      id: 'chat',
      pluginId: 'q',
      kind: 'replace',
      when: { setting: 'layout', equals: 'x' },
      render: () => 'OTHER',
    })

    expect(html('stage', 'D')).toBe('D')
    expect(html('chat', 'D')).toBe('D')

    writePluginSetting('p', 'layout', 'compact')
    expect(html('stage', 'D')).toBe('GATED')
    expect(html('chat', 'D')).toBe('D')

    writePluginSetting('q', 'layout', 'x')
    expect(html('chat', 'D')).toBe('OTHER')
  })

  it('falls back to the declared setting default before any value is stored', () => {
    vi.stubGlobal('localStorage', fakeStorage())
    upsertPlugin({
      id: 'p',
      name: 'p',
      settingsSections: [
        {
          pluginId: 'p',
          title: 'P',
          fields: [{ id: 'hide', label: 'hide', kind: 'toggle', default: true }],
        },
      ],
    })
    registerUiContribution({ id: 'titlebar', pluginId: 'p', kind: 'hide', when: 'hide' })
    expect(html('titlebar', 'D')).toBe('')
    removePlugin('p')
  })

  it('rejects a malformed when condition at registration', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    registerUiContribution({
      id: 'chat',
      pluginId: 'p',
      kind: 'hide',
      when: null as never,
    })
    expect(html('chat', 'D')).toBe('D')
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('非法的 when'))
  })

  it('rejects unknown slot ids and non-render replacements', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    registerUiContribution({ id: 'not.a.slot', pluginId: 'p', kind: 'replace', render: () => 'x' })
    registerUiContribution({ id: 'chat', pluginId: 'p', kind: 'replace' })
    expect(spy).toHaveBeenCalledTimes(2)
    expect(resolveUiSlot('chat').replace).toBeNull()
  })
})
