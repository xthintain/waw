import { describe, expect, it } from 'vitest'
import { dispatchSlash } from '../src/lib/slash/dispatch'
import { detectActiveTrigger, parseInvocation, scanAtRefs } from '../src/lib/slash/parse'
import { formatGoalStatusMessage, syncGoalFromServer } from '../src/lib/slash/goal-store'
import { formatPlanStatusMessage, syncPlanFromServer } from '../src/lib/slash/plan-store'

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
  it('/goal 设定目标并展开（状态由服务端 goal_updated 同步）', () => {
    syncGoalFromServer('s1', null)
    const r = dispatchSlash({
      prefix: '/',
      command: 'goal',
      args: 'ship widget',
      raw: '/goal ship widget',
    })
    expect(r.kind).toBe('expand')
    if (r.kind === 'expand') {
      expect(r.prompt).toContain('ship widget')
      expect(r.prompt).toContain('cmd::subagent')
      expect(r.meta?.goalAction).toBe('set')
    }
  })

  it('/loop 无参数打开定时任务面板', () => {
    const r = dispatchSlash({ prefix: '/', command: 'loop', args: '', raw: '/loop' })
    expect(r.kind).toBe('schedules')
  })

  it('/loop list 同样只打开面板，不发起 run', () => {
    const r = dispatchSlash({ prefix: '/', command: 'loop', args: 'list', raw: '/loop list' })
    expect(r.kind).toBe('schedules')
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

  it('/goal 无参查看状态', () => {
    syncGoalFromServer('s1', {
      objective: 'x',
      status: 'active',
      startedAt: 't',
      updatedAt: 't',
      tokensUsed: 0,
      timeUsedSeconds: 0,
      iterationCount: 0,
    })
    const r = dispatchSlash({ prefix: '/', command: 'goal', args: '', raw: '/goal' })
    expect(r.kind).toBe('goal_control')
    if (r.kind === 'goal_control') {
      expect(r.action).toBe('get')
      expect(r.message).toContain('x')
    }
  })

  it('/goal resume 走 goal_control', () => {
    const r = dispatchSlash({ prefix: '/', command: 'goal', args: 'resume', raw: '/goal resume' })
    expect(r.kind).toBe('goal_control')
    if (r.kind === 'goal_control') expect(r.action).toBe('resume')
  })

  it('/goal clear 走 goal_control', () => {
    const r = dispatchSlash({ prefix: '/', command: 'goal', args: 'clear', raw: '/goal clear' })
    expect(r.kind).toBe('goal_control')
    if (r.kind === 'goal_control') expect(r.action).toBe('clear')
  })

  it('/plan 无参查看状态', () => {
    syncPlanFromServer('s1', {
      id: 'p1',
      sessionId: 's1',
      kind: 'feature',
      title: '面板',
      objective: 'o',
      status: 'active',
      todos: [],
      planDir: '.waw/plans/p1',
      createdAt: 't',
      updatedAt: 't',
    })
    const r = dispatchSlash({ prefix: '/', command: 'plan', args: '', raw: '/plan' })
    expect(r.kind).toBe('plan_control')
    if (r.kind === 'plan_control') {
      expect(r.action).toBe('get')
      expect(r.message).toContain('面板')
    }
  })

  it('/plan feature <目标> 创建', () => {
    const r = dispatchSlash({
      prefix: '/',
      command: 'plan',
      args: 'feature 加暗色模式',
      raw: '/plan feature 加暗色模式',
    })
    expect(r.kind).toBe('plan_control')
    if (r.kind === 'plan_control') {
      expect(r.action).toBe('create')
      expect(r.kindHint).toBe('feature')
      expect(r.objective).toBe('加暗色模式')
    }
  })

  it('/plan pause 走 plan_control', () => {
    const r = dispatchSlash({ prefix: '/', command: 'plan', args: 'pause', raw: '/plan pause' })
    expect(r.kind).toBe('plan_control')
    if (r.kind === 'plan_control') expect(r.action).toBe('pause')
  })

  it('/plan clear 退出 Plan 模式', () => {
    const r = dispatchSlash({ prefix: '/', command: 'plan', args: 'clear', raw: '/plan clear' })
    expect(r.kind).toBe('plan_control')
    if (r.kind === 'plan_control') expect(r.action).toBe('clear')
  })

  it('formatGoalStatusMessage 格式化', () => {
    expect(formatGoalStatusMessage(null)).toContain('无活跃目标')
  })

  it('formatPlanStatusMessage 格式化', () => {
    expect(formatPlanStatusMessage(null)).toContain('无活跃 Plan')
  })
})
