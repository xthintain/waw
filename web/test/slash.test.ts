import { describe, expect, it } from 'vitest'
import { dispatchSlash } from '../src/lib/slash/dispatch'
import { detectActiveTrigger, parseInvocation, scanAtRefs } from '../src/lib/slash/parse'
import { clearGoal, readGoal, setGoalObjective } from '../src/lib/slash/goal-store'

describe('slash parse', () => {
  it('parseInvocation 解析 / 与 $', () => {
    expect(parseInvocation('/loop 30m check'))?.toEqual({
      prefix: '/',
      command: 'loop',
      args: '30m check',
      raw: '/loop 30m check',
    })
    expect(parseInvocation('$skill my-skill'))?.toEqual({
      prefix: '$',
      command: 'skill',
      args: 'my-skill',
      raw: '$skill my-skill',
    })
  })

  it('detectActiveTrigger @ 路径', () => {
    const text = 'see @src/App.tsx ok'
    const at = text.indexOf('@')
    const t = detectActiveTrigger(text, at + 5)
    expect(t?.prefix).toBe('@')
    expect(t?.query).toBe('src/')
  })

  it('scanAtRefs 扫描引用', () => {
    const refs = scanAtRefs('fix @web/src/pages/ChatPage.tsx and @docs/')
    expect(refs.map((r) => r.path)).toEqual(['web/src/pages/ChatPage.tsx', 'docs/'])
  })
})

describe('slash dispatch', () => {
  it('/goal 设定目标并展开', () => {
    clearGoal()
    const r = dispatchSlash({
      prefix: '/',
      command: 'goal',
      args: 'ship widget',
      raw: '/goal ship widget',
    })
    expect(r.kind).toBe('expand')
    if (r.kind === 'expand') {
      expect(r.prompt).toContain('ship widget')
      expect(readGoal()?.objective).toBe('ship widget')
    }
  })

  it('/loop 无参数返回用法', () => {
    const r = dispatchSlash({ prefix: '/', command: 'loop', args: '', raw: '/loop' })
    expect(r.kind).toBe('error')
  })

  it('/workflow 预装占位', () => {
    const r = dispatchSlash({ prefix: '/', command: 'workflow', args: '', raw: '/workflow' })
    expect(r.kind).toBe('workflow_stub')
  })

  it('$mcp 打开面板', () => {
    const r = dispatchSlash({ prefix: '$', command: 'mcp', args: '', raw: '$mcp' })
    expect(r.kind).toBe('open_panel')
    if (r.kind === 'open_panel') expect(r.tab).toBe('mcp')
  })

  it('/goal clear 清除', () => {
    setGoalObjective('x')
    const r = dispatchSlash({ prefix: '/', command: 'goal', args: 'clear', raw: '/goal clear' })
    expect(r.kind).toBe('goal_control')
    expect(readGoal()).toBeNull()
  })
})
