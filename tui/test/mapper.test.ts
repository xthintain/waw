import { describe, expect, it } from 'vitest'
import { mapAgentEvent } from '../src/feed/mapper.js'
import type { AppAction } from '../src/ui-state/reducer.js'
import type { PluginHost } from '../src/plugin/host.js'
import type { MountRequest } from '../src/plugin/model.js'

const collect = () => {
  const actions: AppAction[] = []
  return { actions, dispatch: (a: AppAction) => actions.push(a) }
}
const noopHost: PluginHost = {
  mount: () => {},
  status: () => {},
  unmount: () => {},
  open: () => {},
  close: () => {},
  closeOf: () => () => {},
}

describe('mapAgentEvent', () => {
  it('block → append', () => {
    const { actions, dispatch } = collect()
    mapAgentEvent({ type: 'block', block: { kind: 'text', text: 'hi' } }, dispatch, noopHost)
    expect(actions).toEqual([{ type: 'append', block: { kind: 'text', text: 'hi' } }])
  })

  it('state → setAgentState', () => {
    const { actions, dispatch } = collect()
    mapAgentEvent({ type: 'state', state: 'err' }, dispatch, noopHost)
    expect(actions[0]).toEqual({ type: 'setAgentState', state: 'err' })
  })

  it('metrics → setMetrics', () => {
    const { actions, dispatch } = collect()
    mapAgentEvent({ type: 'metrics', metrics: { ctxUsed: 96_000 } }, dispatch, noopHost)
    expect(actions[0]).toEqual({ type: 'setMetrics', metrics: { ctxUsed: 96_000 } })
  })

  it('context_stats → setMetrics with the threshold as a percentage', () => {
    const { actions, dispatch } = collect()
    mapAgentEvent(
      {
        type: 'context_stats',
        usedTokens: 92_000,
        limitTokens: 128_000,
        thresholdTokens: 108_800,
        compressed: true,
        compressing: false,
      },
      dispatch,
      noopHost,
    )
    expect(actions[0]).toEqual({
      type: 'setMetrics',
      metrics: {
        ctxUsed: 92_000,
        ctxCap: 128_000,
        compactAt: 85,
        compressed: true,
        compressing: false,
      },
    })
  })

  it('hitl → setHitl; hitlDone → clearHitl', () => {
    const { actions, dispatch } = collect()
    mapAgentEvent({ type: 'hitl', id: 'a', prompt: 'ok?' }, dispatch, noopHost)
    mapAgentEvent({ type: 'hitlDone', id: 'a' }, dispatch, noopHost)
    expect(actions[0]).toEqual({
      type: 'setHitl',
      hitl: { id: 'a', prompt: 'ok?', suggest: undefined },
    })
    expect(actions[1]).toEqual({ type: 'clearHitl', id: 'a' })
  })

  it('pluginMount → host.mount', () => {
    const mounts: MountRequest[] = []
    const host: PluginHost = { ...noopHost, mount: (r) => mounts.push(r) }
    const req: MountRequest = {
      uiId: 'x',
      plugin: 'x',
      title: 'x',
      slot: 'overlay',
      lifecycle: 'active',
      pids: [],
      render: () => 'x',
    }
    mapAgentEvent({ type: 'pluginMount', request: req }, collect().dispatch, host)
    expect(mounts).toEqual([req])
  })

  it('pluginStatus → host.status', () => {
    const calls: [string, string, number[] | undefined][] = []
    const host: PluginHost = { ...noopHost, status: (u, l, p) => calls.push([u, l, p]) }
    mapAgentEvent(
      { type: 'pluginStatus', uiId: 'x', lifecycle: 'done', pids: [1, 2] },
      collect().dispatch,
      host,
    )
    expect(calls).toEqual([['x', 'done', [1, 2]]])
  })

  it('pluginUnmount → host.unmount', () => {
    const unmounts: string[] = []
    const host: PluginHost = { ...noopHost, unmount: (u) => unmounts.push(u) }
    mapAgentEvent({ type: 'pluginUnmount', uiId: 'x' }, collect().dispatch, host)
    expect(unmounts).toEqual(['x'])
  })
})
