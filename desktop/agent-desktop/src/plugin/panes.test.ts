import { afterEach, describe, expect, it } from 'vitest'
import type { ComponentType } from 'react'
import {
  getPluginPanes,
  getPluginSurfaces,
  registerPlugin,
  removePlugin,
  upsertPlugin,
} from './registry'

const Component: ComponentType = () => null
const cleanups: (() => void)[] = []

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.()
})

describe('plugin panes and surfaces', () => {
  it('namespaces ids by plugin so two plugins cannot collide', () => {
    cleanups.push(
      registerPlugin({
        id: 't.a',
        name: 'A',
        panes: [{ id: 'main', label: 'A 面板', component: Component, dock: true, icon: 'globe' }],
        surfaces: [{ id: 'main', label: 'A 页面', component: Component }],
      }),
      registerPlugin({
        id: 't.b',
        name: 'B',
        panes: [{ id: 'main', label: 'B 面板', component: Component }],
        surfaces: [{ id: 'main', label: 'B 页面', component: Component }],
      }),
    )

    const panes = getPluginPanes().filter((pane) => pane.pluginId.startsWith('t.'))
    expect(panes.map((pane) => pane.id)).toEqual(['pane:t.a:main', 'pane:t.b:main'])
    expect(panes[0]).toMatchObject({
      pluginName: 'A',
      label: 'A 面板',
      dock: true,
      icon: 'globe',
    })

    const surfaces = getPluginSurfaces().filter((surface) => surface.pluginId.startsWith('t.'))
    expect(surfaces.map((surface) => surface.id)).toEqual(['plugin:t.a:main', 'plugin:t.b:main'])
  })

  it('keeps panes when a later upsert only adds commands', () => {
    cleanups.push(() => removePlugin('t.merge'))
    upsertPlugin({
      id: 't.merge',
      name: 'Merge',
      panes: [{ id: 'p', label: 'P', component: Component }],
    })
    upsertPlugin({
      id: 't.merge',
      name: 'Merge',
      commands: [{ id: 'c', label: 'C', run: () => {} }],
    })
    expect(getPluginPanes().some((pane) => pane.id === 'pane:t.merge:p')).toBe(true)
  })

  it('removes every contribution with the plugin', () => {
    const off = registerPlugin({
      id: 't.gone',
      name: 'Gone',
      panes: [{ id: 'p', label: 'P', component: Component }],
      surfaces: [{ id: 's', label: 'S', component: Component }],
    })
    expect(getPluginPanes().some((pane) => pane.pluginId === 't.gone')).toBe(true)
    off()
    expect(getPluginPanes().some((pane) => pane.pluginId === 't.gone')).toBe(false)
    expect(getPluginSurfaces().some((surface) => surface.pluginId === 't.gone')).toBe(false)
  })
})
