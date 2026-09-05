import { describe, expect, it } from 'vitest'
import { pathForView, viewFromPath } from '../src/lib/app-route'
import { useUiStore } from '../src/stores/ui.store'

describe('app-route', () => {
  it('工程树路径独立于工作区聊天页', () => {
    expect(pathForView('trees')).toBe('/trees')
    expect(viewFromPath('/trees')).toBe('trees')
    expect(viewFromPath('/trees/')).toBe('trees')
    expect(viewFromPath('/')).toBe('chat')
    expect(pathForView('treeChat')).toBe('/trees/chat')
    expect(viewFromPath('/trees/chat')).toBe('treeChat')
    expect(viewFromPath('/unknown')).toBe('chat')
  })

  it('setView 把工程树写入 history，刷新可按路径还原', () => {
    window.history.replaceState(null, '', '/')
    useUiStore.getState().setView('trees')
    expect(window.location.pathname).toBe('/trees')
    expect(viewFromPath(window.location.pathname)).toBe('trees')
    useUiStore.getState().setView('chat')
    expect(window.location.pathname).toBe('/')
  })
})
