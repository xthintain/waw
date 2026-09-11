import { beforeEach, describe, expect, it } from 'vitest'
import { clearRegistry, getUI, registerUI, removeUI } from '../src/plugin/registry.js'
import { createPluginHost } from '../src/plugin/host.js'
import type { PluginHost } from '../src/plugin/host.js'
import { registerDefect } from '../src/plugin/demo/defect.js'
import type { PluginUICtx, MountRequest } from '../src/plugin/model.js'
import type { AppAction } from '../src/ui-state/reducer.js'

const noopCtx: PluginUICtx = { lifecycle: 'active', pids: [1], close: () => {} }

const mountReq = (over: Partial<MountRequest> = {}): MountRequest => ({
  uiId: 'defect.scan',
  plugin: 'defect',
  title: 'scan · defect',
  slot: 'overlay',
  lifecycle: 'active',
  pids: [4213, 4214],
  render: () => 'x',
  ...over,
})

describe('plugin registry', () => {
  beforeEach(() => clearRegistry())

  it('registers and retrieves a render by uiId', () => {
    const render = () => 'x'
    registerUI('a.ui', render)
    expect(getUI('a.ui')).toBe(render)
  })

  it('removeUI deletes a render', () => {
    registerUI('a.ui', () => 'x')
    removeUI('a.ui')
    expect(getUI('a.ui')).toBeUndefined()
  })

  it('a missing uiId returns undefined (no throw)', () => {
    expect(getUI('nope')).toBeUndefined()
  })

  it('clearRegistry empties the map', () => {
    registerUI('a.ui', () => 'x')
    clearRegistry()
    expect(getUI('a.ui')).toBeUndefined()
  })

  it('a render receives the plugin ctx', () => {
    let seen: PluginUICtx | null = null
    registerUI('a.ui', (ctx) => {
      seen = ctx
      return 'x'
    })
    getUI('a.ui')!(noopCtx)
    expect(seen).toBe(noopCtx)
  })
})

describe('plugin host', () => {
  beforeEach(() => clearRegistry())

  const collect = () => {
    const actions: AppAction[] = []
    return { actions, dispatch: (a: AppAction) => actions.push(a) }
  }

  it('mount registers the render and dispatches pluginMount with the slot info', () => {
    const { actions, dispatch } = collect()
    const host = createPluginHost(dispatch)
    host.mount(mountReq())
    expect(getUI('defect.scan')).toBeDefined()
    expect(actions).toEqual([
      {
        type: 'pluginMount',
        ui: {
          uiId: 'defect.scan',
          plugin: 'defect',
          title: 'scan · defect',
          slot: 'overlay',
          edge: undefined,
          key: undefined,
          lifecycle: 'active',
          pids: [4213, 4214],
        },
      },
    ])
  })

  it('status dispatches pluginStatus with lifecycle and pids', () => {
    const { actions, dispatch } = collect()
    const host = createPluginHost(dispatch)
    host.status('defect.scan', 'done', [])
    expect(actions[0]).toMatchObject({
      type: 'pluginStatus',
      uiId: 'defect.scan',
      lifecycle: 'done',
      pids: [],
    })
  })

  it('status with no pids omits the field (keeps current)', () => {
    const { actions, dispatch } = collect()
    createPluginHost(dispatch).status('defect.scan', 'error')
    expect(actions[0]).toEqual({ type: 'pluginStatus', uiId: 'defect.scan', lifecycle: 'error' })
  })

  it('unmount removes the render and dispatches pluginUnmount', () => {
    const { actions, dispatch } = collect()
    const host = createPluginHost(dispatch)
    host.mount(mountReq())
    host.unmount('defect.scan')
    expect(getUI('defect.scan')).toBeUndefined()
    expect(actions[1]).toEqual({ type: 'pluginUnmount', uiId: 'defect.scan' })
  })

  it('open and close dispatch the matching actions', () => {
    const { actions, dispatch } = collect()
    const host = createPluginHost(dispatch)
    host.open('defect.scan')
    host.close('defect.scan')
    expect(actions[0]).toEqual({ type: 'pluginOpen', uiId: 'defect.scan' })
    expect(actions[1]).toEqual({ type: 'pluginClose', uiId: 'defect.scan' })
  })

  it('closeOf binds a uiId to pluginClose', () => {
    const { actions, dispatch } = collect()
    const host = createPluginHost(dispatch)
    host.closeOf('defect.scan')()
    expect(actions[0]).toEqual({ type: 'pluginClose', uiId: 'defect.scan' })
  })
})

describe('demo defect plugin', () => {
  it('mounts three UIs across every slot', () => {
    const mounts: MountRequest[] = []
    const host: PluginHost = {
      mount: (r) => mounts.push(r),
      status: () => {},
      unmount: () => {},
      open: () => {},
      close: () => {},
      closeOf: () => () => {},
    }
    registerDefect(host)
    expect(mounts.map((m) => m.uiId)).toEqual(['defect.scan', 'defect.inbox', 'defect.watch'])
    expect(mounts.map((m) => m.slot)).toEqual(['overlay', 'panel', 'topbar'])
  })
})
