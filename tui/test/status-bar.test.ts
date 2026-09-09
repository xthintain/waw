// StatusBar 段组装 smoke：renderToString 单行（clip 恒 1 行）+ 段序/计数/显示条件。
// 纯组件无 runtime 依赖：resetChatStoreForTest + setState 灌参数直接渲染。
/* eslint-disable no-control-regex -- 断言前剥离 ANSI 色码 */
import { createElement } from 'react'
import { renderToString } from 'ink'
import { beforeEach, describe, expect, it } from 'vitest'
import { StatusBar } from '../src/ui/status-bar.js'
import { resetChatStoreForTest, useChatStore } from '../src/state/chat-store.js'

function render(): string {
  return renderToString(createElement(StatusBar)).replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
}

beforeEach(() => {
  resetChatStoreForTest()
})

describe('StatusBar 段组装（恒 1 行）', () => {
  it('空态仅 /help，恒 1 行', () => {
    const out = render()
    expect(out.split('\n')).toHaveLength(1)
    expect(out).toContain('/help')
  })

  it('模型/stub/会话/busy 段按序', () => {
    useChatStore.setState({
      llmMeta: { model: 'gpt-4o', stub: true },
      sessionTitle: 'demo',
      busy: true,
    })
    const out = render()
    expect(out.split('\n')).toHaveLength(1)
    expect(out).toContain('● gpt-4o (stub demo, no apiKey)')
    expect(out).toContain('demo')
    expect(out).toContain('running')
    expect(out).toContain('Esc to interrupt')
    expect(out.indexOf('running')).toBeLessThan(out.indexOf('/help'))
  })

  it('plugins 三计数 + ⧉ 槽位 + tools 计数段（顺序：busy → plugins → ⧉ → tools）', () => {
    useChatStore.setState({ llmMeta: { model: 'm', stub: false }, busy: true })
    useChatStore.getState().setPluginSummary({
      connected: 2,
      idle: 1,
      error: 0,
      loaded: 1,
      maxLoaded: 3,
      toolCount: 17,
    })
    const out = render()
    expect(out.split('\n')).toHaveLength(1)
    expect(out).toContain('plugins ●2 ○1 ✗0')
    expect(out).toContain('⧉ 1/3')
    expect(out).toContain('tools 17')
    expect(out.indexOf('plugins')).toBeLessThan(out.indexOf('⧉'))
    expect(out.indexOf('⧉')).toBeLessThan(out.indexOf('tools'))
    expect(out.indexOf('running')).toBeLessThan(out.indexOf('plugins'))
  })

  it('plugins 三计数全 0：不显示 plugins 段；无上限（∞）且 0 loaded：不显示 ⧉ 段；tools 仍显', () => {
    useChatStore.setState({ llmMeta: { model: 'm', stub: false } })
    useChatStore.getState().setPluginSummary({
      connected: 0,
      idle: 0,
      error: 0,
      loaded: 0,
      maxLoaded: Number.POSITIVE_INFINITY,
      toolCount: 17,
    })
    const out = render()
    expect(out.split('\n')).toHaveLength(1)
    expect(out).not.toContain('plugins')
    expect(out).not.toContain('⧉')
    expect(out).toContain('tools 17')
  })

  it('无限上限已 loaded：显示 ⧉ l/∞', () => {
    useChatStore.setState({ llmMeta: { model: 'm', stub: false } })
    useChatStore.getState().setPluginSummary({
      connected: 1,
      idle: 0,
      error: 0,
      loaded: 1,
      maxLoaded: Number.POSITIVE_INFINITY,
      toolCount: 17,
    })
    const out = render()
    expect(out).toContain('⧉ 1/∞')
  })

  it('超宽段组装仍恒 1 行（clip 以 … 收尾）', () => {
    useChatStore.setState({ llmMeta: { model: 'm', stub: false }, sessionTitle: 'x'.repeat(200) })
    useChatStore.getState().setPluginSummary({
      connected: 2,
      idle: 1,
      error: 3,
      loaded: 2,
      maxLoaded: 3,
      toolCount: 17,
    })
    const out = render()
    expect(out.split('\n')).toHaveLength(1)
    expect(out).toContain('…')
  })
})

describe('StatusBar 两栏（P-C 界面密度：左信息 + 右提示 /help 贴右端）', () => {
  it('右段 /help 与左段分离并贴行尾，恒 1 行', () => {
    useChatStore.setState({
      llmMeta: { model: 'gpt-4o', stub: true },
      sessionTitle: 'demo',
      busy: true,
    })
    const out = render()
    expect(out.split('\n')).toHaveLength(1)
    expect(out).toContain('/help')
    expect(out.trimEnd().endsWith('/help')).toBe(true)
  })

  it('左段超宽时右段丢弃（不折行不溢出），恒 1 行', () => {
    useChatStore.setState({ llmMeta: { model: 'm', stub: false }, sessionTitle: 'x'.repeat(80) })
    const out = render()
    expect(out.split('\n')).toHaveLength(1)
    expect(out).not.toContain('/help')
  })
})
