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

  it('/workflow 无参打开工作流', () => {
    const r = dispatchSlash({ prefix: '/', command: 'workflow', args: '', raw: '/workflow' })
    expect(r.kind).toBe('workflow')
    if (r.kind === 'workflow') expect(r.action).toEqual({ action: 'open' })
  })

  it('/workflow run 解析模板目标', () => {
    const r = dispatchSlash({
      prefix: '/',
      command: 'workflow',
      args: 'run gold-pipeline',
      raw: '/workflow run gold-pipeline',
    })
    expect(r.kind).toBe('workflow')
    if (r.kind === 'workflow') {
      expect(r.action).toEqual({ action: 'run', target: 'gold-pipeline' })
    }
  })

  it('/workflow pause 明确不支持', () => {
    const r = dispatchSlash({
      prefix: '/',
      command: 'workflow',
      args: 'pause',
      raw: '/workflow pause',
    })
    expect(r.kind).toBe('error')
  })

  it('$mcp 打开面板', () => {
    const r = dispatchSlash({ prefix: '$', command: 'mcp', args: '', raw: '$mcp' })
    expect(r.kind).toBe('open_panel')
    if (r.kind === 'open_panel') expect(r.tab).toBe('mcp')
  })

  it('$资源名 按 Hub 匹配 skill', () => {
    const r = dispatchSlash(
      { prefix: '$', command: 'nova-assistant', args: '', raw: '$nova-assistant' },
      {
        resources: [
          {
            id: '1',
            name: 'nova-assistant',
            kind: 'skill',
            path: 'skills/nova/SKILL.md',
          },
        ],
      },
    )
    expect(r.kind).toBe('expand')
    if (r.kind === 'expand') {
      expect(r.command).toBe('skill')
      expect(r.prompt).toContain('nova-assistant')
      expect(r.prompt).toContain('不要调用 search_plugins')
    }
  })

  it('$ 补全按名称过滤资源', async () => {
    const { toDollarResourceSuggestItems } = await import('../src/lib/slash/registry')
    const items = toDollarResourceSuggestItems('play', [
      { id: 'a', name: 'playwright-mcp', kind: 'mcp', description: 'browser' },
      { id: 'b', name: 'nova-assistant', kind: 'skill' },
    ])
    expect(items.some((i) => i.label === '$playwright-mcp')).toBe(true)
    expect(items.some((i) => i.label === '$nova-assistant')).toBe(false)
  })

  it('$ 补全状态用已连接/常驻而非已加载', async () => {
    const { toDollarResourceSuggestItems, resourceRuntimeLabel } =
      await import('../src/lib/slash/registry')
    expect(
      resourceRuntimeLabel({
        id: 'm1',
        name: 'mcp-memory',
        kind: 'mcp',
        loaded: true,
        status: 'connected',
      }),
    ).toBe(' · 已连接')
    expect(
      resourceRuntimeLabel({
        id: 'hub:builtin',
        name: '内置工具',
        kind: 'plugin',
        loaded: true,
        readonly: true,
      }),
    ).toBe(' · 常驻')
    expect(resourceRuntimeLabel({ id: 's1', name: 'nova', kind: 'skill', loaded: true })).toBe('')

    const items = toDollarResourceSuggestItems('mcp-mem', [
      {
        id: 'm1',
        name: 'mcp-memory',
        kind: 'mcp',
        description: 'memory',
        loaded: true,
        status: 'connected',
      },
    ])
    const desc = items.find((i) => i.label === '$mcp-memory')?.description ?? ''
    expect(desc).toContain('已连接')
    expect(desc).not.toContain('已加载')
  })

  it('/goal clear 清除', () => {
    setGoalObjective('x')
    const r = dispatchSlash({ prefix: '/', command: 'goal', args: 'clear', raw: '/goal clear' })
    expect(r.kind).toBe('goal_control')
    expect(readGoal()).toBeNull()
  })
})
