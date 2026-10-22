import { describe, expect, it } from 'vitest'
import { pathForView, syncViewToHistory, viewFromPath } from '../src/lib/app-route'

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

  it('/sessions 直达 + 未知路径回落 chat', () => {
    expect(pathForView('sessions')).toBe('/sessions')
    expect(viewFromPath('/sessions')).toBe('sessions')
    expect(viewFromPath('/sessions/')).toBe('sessions')
    expect(viewFromPath('/sittings')).toBe('chat')
    expect(viewFromPath('')).toBe('chat')
  })

  it('带 query/hash 的路径仍能识别视图', () => {
    expect(viewFromPath('/trees?tab=1')).toBe('trees')
    expect(viewFromPath('/sessions#bottom')).toBe('sessions')
    expect(viewFromPath('/?q=1')).toBe('chat')
  })

  it('syncViewToHistory push/replace 写入 URL 并保留 query/hash', () => {
    window.history.replaceState(null, '', '/?q=1#frag')
    syncViewToHistory('plugins', 'replace')
    expect(window.location.pathname).toBe('/plugins')
    expect(window.location.search).toBe('?q=1')
    expect(window.location.hash).toBe('#frag')
    syncViewToHistory('workflows', 'push')
    expect(window.location.pathname).toBe('/workflows')
    // 当前路径与目标一致 → 不重复入栈
    const before = window.history.length
    syncViewToHistory('workflows', 'push')
    expect(window.history.length).toBe(before)
    window.history.replaceState(null, '', '/')
  })
})
