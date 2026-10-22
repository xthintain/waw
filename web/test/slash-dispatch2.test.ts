// dispatch 未覆盖分支：workflow 子命令矩阵、subagent/btw/未知前缀/$资源提示、enrichWithAtRefs。
import { describe, expect, it } from 'vitest'
import { dispatchSlash, enrichWithAtRefs } from '../src/lib/slash/dispatch'
import { parseInvocation } from '../src/lib/slash/parse'
import type { SlashDispatchResult, SlashResourceItem } from '../src/lib/slash/types'

const inv = (raw: string, prefix: '/' | '$' = '/') => {
  const p = parseInvocation(raw)!
  expect(p.prefix).toBe(prefix)
  return p
}
const wf = (args: string): SlashDispatchResult =>
  dispatchSlash(inv(`/workflow${args ? ' ' + args : ''}`))
const okWorkflow = (args: string) => {
  const r = wf(args)
  expect(r.kind).toBe('workflow')
  return r.kind === 'workflow' ? r.action : (expect.unreachable() as never)
}

describe('/workflow 子命令矩阵', () => {
  it('无参 → open', () => {
    expect(okWorkflow('')).toEqual({ action: 'open' })
  })

  it('list / ls → list', () => {
    expect(okWorkflow('list')).toEqual({ action: 'list' })
    expect(okWorkflow('ls')).toEqual({ action: 'list' })
  })

  it('status / st：带 runId 透传，缺省 undefined', () => {
    expect(okWorkflow('status r1')).toEqual({ action: 'status', runId: 'r1' })
    expect(okWorkflow('st r2')).toEqual({ action: 'status', runId: 'r2' })
    expect(okWorkflow('status')).toEqual({ action: 'status', runId: undefined })
  })

  it('stop / cancel：带 runId 透传，缺省 undefined', () => {
    expect(okWorkflow('stop r9')).toEqual({ action: 'stop', runId: 'r9' })
    expect(okWorkflow('cancel')).toEqual({ action: 'stop', runId: undefined })
  })

  it('run：缺参数报 usage；带参数透传目标', () => {
    const err = wf('run')
    expect(err.kind === 'error' && err.message).toContain('用法: /workflow')
    expect(okWorkflow('run 每日巡检')).toEqual({ action: 'run', target: '每日巡检' })
    expect(okWorkflow('run {"a":1}')).toEqual({ action: 'run', target: '{"a":1}' })
  })

  it('save：无 { 视为纯名称；有 { 拆名与 JSON；JSON 置首报 usage；缺参报 usage', () => {
    expect(okWorkflow('save 每日巡检')).toEqual({
      action: 'save',
      name: '每日巡检',
      description: '',
    })
    const withJson = okWorkflow('save 每日巡检 {"a": 1}')
    expect(withJson).toEqual({
      action: 'save',
      name: '每日巡检',
      description: '',
      promptJson: '{"a": 1}',
    })
    expect(wf('save {"a":1}').kind === 'error').toBe(true)
    expect(wf('save').kind === 'error').toBe(true)
  })

  it('help/-h/--help 与未知子命令均报 usage；pause/resume 提示不支持', () => {
    for (const sub of ['help', '-h', '--help', 'bogus']) {
      const r = wf(sub)
      expect(r.kind === 'error' && r.message).toContain('/workflow stop')
    }
    const paused = wf('pause')
    expect(paused.kind === 'error' && paused.message).toContain('工作流 Run 不支持 pause')
    const resumed = wf('resume run1')
    expect(resumed.kind === 'error' && resumed.message).toContain('/workflow stop [runId]')
  })
})

describe('/subagent 与 /btw', () => {
  it('空参报错，带任务展开为 subagent 指令', () => {
    const empty = dispatchSlash(inv('/subagent'))
    expect(empty.kind === 'error' && empty.message).toContain('请提供子任务')
    const r = dispatchSlash(inv('/subagent 跑一遍冒烟测试'))
    expect(r.kind).toBe('expand')
    if (r.kind === 'expand') {
      expect(r.command).toBe('subagent')
      expect(r.prompt).toContain('subagent 工具')
      expect(r.prompt).toContain('跑一遍冒烟测试')
    }
  })

  it('/btw 空参报 usage；带问题返回 btw 分支与展开', () => {
    const empty = dispatchSlash(inv('/btw'))
    expect(empty.kind === 'error' && empty.message).toBe('用法: /btw <问题>')
    const r = dispatchSlash(inv('/btw 部署好了吗？'))
    expect(r.kind).toBe('btw')
    if (r.kind === 'btw') {
      expect(r.question).toBe('部署好了吗？')
      expect(r.expanded).toContain('旁路提问')
      expect(r.expanded).toContain('部署好了吗？')
    }
  })
})

describe('未知命令与前缀', () => {
  it('未知内置命令 → passthrough 原文', () => {
    const r = dispatchSlash(inv('/wibble arg'))
    expect(r).toEqual({ kind: 'passthrough', text: '/wibble arg' })
  })

  it('未知前缀（如 @）→ error', () => {
    const r = dispatchSlash({ prefix: '@', command: 'x', args: '', raw: '@x' })
    expect(r.kind === 'error' && r.message).toContain('未知前缀')
  })
})

describe('$资源分发', () => {
  const resources: SlashResourceItem[] = [
    { id: 's1', name: 'deploy', kind: 'skill', path: '/skills/deploy.md' },
    { id: 'm1', name: 'gitlab', kind: 'mcp', loaded: true },
    { id: 'p1', name: 'jira', kind: 'plugin' },
  ]

  it('未知资源 → error 且带资源提示', () => {
    const r = dispatchSlash(inv('$nothing', '$'), { resources })
    expect(r.kind).toBe('error')
    if (r.kind === 'error') {
      expect(r.message).toContain('未知资源: $nothing')
      expect(r.message).toContain('$deploy')
    }
  })

  it('无任何资源 → 提示先去插件页安装', () => {
    const r = dispatchSlash(inv('$nothing', '$'), { resources: [] })
    expect(r.kind === 'error' && r.message).toContain('当前 Hub 无已安装资源')
  })

  it('skill 展开含路径与附加说明', () => {
    const r = dispatchSlash(inv('$deploy 按灰度来', '$'), { resources })
    expect(r.kind).toBe('expand')
    if (r.kind === 'expand') {
      expect(r.prompt).toContain('Skill 路径：/skills/deploy.md')
      expect(r.prompt).toContain('## 用户附加说明')
      expect(r.prompt).toContain('按灰度来')
      expect(r.meta).toMatchObject({ skillName: 'deploy', kind: 'skill' })
    }
  })

  it('mcp 展开含连接态与用户意图', () => {
    const r = dispatchSlash(inv('$gitlab 查流水线', '$'), { resources })
    expect(r.kind).toBe('expand')
    if (r.kind === 'expand') {
      expect(r.prompt).toContain('使用 MCP: gitlab')
      expect(r.prompt).toContain('已激活')
      expect(r.prompt).toContain('## 用户意图')
    }
  })

  it('$skills → 打开 skill 面板；$skill <名> → 展开该 skill', () => {
    const panel = dispatchSlash(inv('$skills', '$'), { resources })
    expect(panel).toEqual({ kind: 'open_panel', panel: 'plugins', tab: 'skill' })
    const direct = dispatchSlash(inv('$skill deploy', '$'), { resources })
    expect(direct.kind === 'expand' && direct.meta?.skillName).toBe('deploy')
  })
})

describe('enrichWithAtRefs', () => {
  it('无 @引用 原样返回', () => {
    expect(enrichWithAtRefs('看看这个文件')).toBe('看看这个文件')
    expect(enrichWithAtRefs('mail me at a@b.com')).toBe('mail me at a@b.com')
  })

  it('追加路径引用块，目录标注 (目录)', () => {
    const out = enrichWithAtRefs('对比 @web/src 与 @docs/ 差异')
    expect(out).toContain('[路径引用]')
    // 现状：matches 带前导分隔符，replace(/^[,(\s]+/) 剥离后得到纯路径
    expect(out).toContain('- web/src')
    expect(out).toContain('- docs/ (目录)')
    expect(out.startsWith('对比 @web/src')).toBe(true)
  })

  it('行首与括号后的 @ 都识别（括号紧贴时路径尾部残留右括号——trim 不处理闭合括号）', () => {
    expect(enrichWithAtRefs('@README.md')).toContain('- README.md')
    expect(enrichWithAtRefs('看(@package.json)')).toContain('- @package.json)')
    expect(enrichWithAtRefs('看 (@package.json)')).toContain('- @package.json)')
    expect(enrichWithAtRefs('看 ,@package.json')).toContain('- @package.json')
  })
})
