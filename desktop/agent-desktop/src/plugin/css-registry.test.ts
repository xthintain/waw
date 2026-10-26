import { afterEach, describe, expect, it, vi } from 'vitest'
import { writePluginSetting } from './registry'
import { createCssRegistry } from './css-registry'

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

afterEach(() => {
  vi.unstubAllGlobals()
})

function setup() {
  const writes: string[] = []
  const registry = createCssRegistry((css) => writes.push(css))
  return { registry, writes, last: () => writes[writes.length - 1] ?? '' }
}

describe('plugin CSS registry', () => {
  it('composes rules in registration order with attribution comments', () => {
    const { registry, last } = setup()
    registry.set('p', 'main', '.a{color:red}')
    registry.set('q', 'main', '.b{color:blue}')
    expect(last()).toBe('/* p:main */\n.a{color:red}\n/* q:main */\n.b{color:blue}')
  })

  it('upserts a key in place and removes exactly what a disposer owns', () => {
    const { registry, last } = setup()
    const dispose = registry.add('p', '.one{}')
    registry.add('p', '.two{}')
    registry.set('p', 'main', '.three{}')
    expect(last()).toContain('.one{}')
    expect(last()).toContain('.two{}')
    expect(last()).toContain('.three{}')

    dispose()
    expect(last()).not.toContain('.one{}')
    expect(last()).toContain('.two{}')

    registry.remove('p')
    expect(last()).toBe('')
  })

  it('removes every record for one plugin without touching others', () => {
    const { registry, last } = setup()
    registry.set('p', 'a', '.p{}')
    registry.set('q', 'a', '.q{}')
    registry.removePlugin('p')
    expect(last()).toBe('/* q:a */\n.q{}')
  })

  it('normalises keys the same way for set and remove', () => {
    const { registry, last } = setup()
    registry.set('p', '  mood  ', '.x{}')
    expect(last()).toContain('.x{}')
    registry.remove('p', '  mood  ')
    expect(last()).toBe('')
    registry.set('p', '', '.main{}')
    registry.remove('p', '')
    expect(last()).toBe('')
  })

  it('includes a rule only while its plugin setting matches', () => {
    vi.stubGlobal('localStorage', fakeStorage())
    const { registry, last } = setup()
    registry.add('p', '.gated{}', { setting: 'neon', equals: true })
    expect(last()).toBe('')

    writePluginSetting('p', 'neon', true)
    registry.refresh()
    expect(last()).toContain('.gated{}')

    writePluginSetting('p', 'neon', false)
    registry.refresh()
    expect(last()).toBe('')
  })

  it('ignores a malformed gate instead of composing a broken sheet', () => {
    const { registry, last } = setup()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    registry.set('p', 'bad', '.x{}', { setting: 's', oneOf: 'nope' } as never)
    expect(last()).toBe('')
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('非法的 CSS when'))
  })

  it('drops a thumb-style gate when a key is re-set without one', () => {
    vi.stubGlobal('localStorage', fakeStorage())
    const { registry, last } = setup()
    registry.set('p', 'skin', '.a{}', { setting: 'on', equals: true })
    expect(last()).toBe('')
    registry.set('p', 'skin', '.b{}')
    expect(last()).toContain('.b{}')
  })

  it('serialises theme tokens and rejects values that would break the sheet', () => {
    const { registry, last } = setup()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    registry.tokens('p', {
      '--accent': '#ff0000',
      '--radius': '12px',
      'not-a-var': 'x',
      '--bad': 'red; } body { display:none',
      '--open': 'red {',
      '--comment': 'red /*',
    })
    expect(last()).toContain('--accent: #ff0000;')
    expect(last()).toContain('--radius: 12px;')
    expect(last()).not.toContain('not-a-var')
    expect(last()).not.toContain('display:none')
    expect(last()).not.toContain('--open')
    expect(last()).not.toContain('--comment')
    expect(spy).toHaveBeenCalledTimes(4)
    spy.mockRestore()
  })
})
