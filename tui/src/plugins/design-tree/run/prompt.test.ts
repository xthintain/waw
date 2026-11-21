import { describe, expect, it } from 'vitest'
import type { DesignNode, DesignTree } from '@waw/shared-types'
import {
  IMPLEMENT_SYSTEM,
  INTEGRATE_SYSTEM,
  implementPrompt,
  integrationPrompt,
  parseIntegrationReport,
  parseNodeReport,
} from './prompt.js'

const AT = '2026-01-01T00:00:00.000Z'

function node(patch: Partial<DesignNode> & Pick<DesignNode, 'id' | 'title'>): DesignNode {
  return {
    kind: 'capability',
    parentId: 'f',
    tag: '## 概述\n能力。\n## 架构\n改 `src/a.ts`。',
    status: 'pending',
    order: 0,
    createdAt: AT,
    updatedAt: AT,
    ...patch,
  }
}

function tree(): DesignTree {
  return {
    id: 't',
    sessionId: 's',
    title: '示例项目',
    objective: '让用户能登录',
    status: 'active',
    revision: 1,
    nodes: [],
    createdAt: AT,
    updatedAt: AT,
  }
}

describe('parseNodeReport', () => {
  it('accepts a bare JSON object and a fenced/chatty tail', () => {
    expect(parseNodeReport('{"ok":true,"summary":"done"}')).toEqual({
      ok: true,
      summary: 'done',
    })
    expect(
      parseNodeReport(
        '说明一段\n```json\n{"ok":true,"files":["src/a.ts"],"tests":"vitest ok"}\n```',
      ),
    ).toEqual({ ok: true, files: ['src/a.ts'], tests: 'vitest ok' })
  })

  it('accepts the {text} shape a nested host may return', () => {
    expect(parseNodeReport({ text: '{"ok":true,"summary":"x"}' })).toEqual({
      ok: true,
      summary: 'x',
    })
  })

  it('fills a reason when the agent fails silently', () => {
    expect(parseNodeReport('{"ok":false}')?.reason).toBe('实现 agent 报告失败但没给原因')
  })

  it('rejects text that is not a boolean-ok report', () => {
    expect(parseNodeReport('看起来做完了')).toBeNull()
    expect(parseNodeReport('{"summary":"没有 ok"}')).toBeNull()
    expect(parseNodeReport('{"ok":"true"}')).toBeNull()
    expect(parseNodeReport('')).toBeNull()
  })
})

describe('parseIntegrationReport', () => {
  it('reads the test verdict and clamps rounds', () => {
    expect(
      parseIntegrationReport('{"ok":true,"command":"pnpm test","summary":"绿","rounds":2}'),
    ).toEqual({ ok: true, command: 'pnpm test', summary: '绿', rounds: 2 })
    expect(parseIntegrationReport('{"ok":true,"rounds":0}')?.rounds).toBe(1)
  })

  it('keeps failure output for the execution record', () => {
    expect(
      parseIntegrationReport('{"ok":false,"reason":"测试失败","failures":"2 failing"}'),
    ).toEqual({ ok: false, reason: '测试失败', failures: '2 failing' })
    expect(parseIntegrationReport('{"ok":false}')?.reason).toBe('集成 agent 报告失败但没给原因')
  })
})

describe('implementPrompt', () => {
  it('states the node, its ancestors and what closing it takes', () => {
    const prompt = implementPrompt({
      tree: tree(),
      node: node({ id: 'c2', title: '错误提示' }),
      ancestors: [
        node({ id: 'm', title: '账户', kind: 'module', parentId: null }),
        node({ id: 'f', title: '登录', kind: 'feature' }),
        node({ id: 'c2', title: '错误提示' }),
      ],
      dependencies: [],
    })
    expect(prompt).toContain('项目：示例项目')
    expect(prompt).toContain('目标：让用户能登录')
    expect(prompt).toContain('- [module] 账户')
    expect(prompt).toContain('- [feature] 登录')
    expect(prompt).toContain('本次只实现这个节点：[capability] 错误提示（c2）')
    expect(prompt).toContain('该节点没有依赖')
    expect(prompt).toContain('"ok": true')
    expect(prompt).not.toContain('- [capability] 错误提示')
  })

  it('hands over the dependency summaries so the new agent can wire into them', () => {
    const prompt = implementPrompt({
      tree: tree(),
      node: node({ id: 'c2', title: '错误提示', dependsOn: ['c1'] }),
      ancestors: [],
      dependencies: [
        {
          node: node({ id: 'c1', title: '表单校验', tag: '## 架构\n校验在 `src/form.ts`。' }),
          note: '新增 validate()',
          state: 'this-run',
        },
        {
          node: node({ id: 'c0', title: '路由' }),
          state: 'prior',
        },
      ],
    })
    expect(prompt).toContain('先读这些已完成的相关节点')
    expect(prompt).toContain('表单校验（c1，本次运行完成）')
    expect(prompt).toContain('实现摘要：新增 validate()')
    expect(prompt).toContain('校验在 `src/form.ts`')
    expect(prompt).toContain('路由（c0，此前已完成/待确认）')
  })

  it('tells the agent it has no human channel and may not touch other nodes', () => {
    expect(IMPLEMENT_SYSTEM).toContain('人工确认通道')
    expect(IMPLEMENT_SYSTEM).toContain('只改本节点')
    expect(INTEGRATE_SYSTEM).toContain('真实测试命令')
  })
})

describe('integrationPrompt', () => {
  it('lists every report and the explicit test command', () => {
    const prompt = integrationPrompt({
      tree: tree(),
      reports: [
        {
          node: node({ id: 'c1', title: '表单校验' }),
          summary: '新增 validate()',
          files: ['src/form.ts', 'src/form.test.ts'],
          tests: 'vitest form.test.ts 通过',
        },
      ],
      testCommand: 'pnpm --filter @waw/tui test',
    })
    expect(prompt).toContain('本次已实现的节点')
    expect(prompt).toContain('- 表单校验（c1）')
    expect(prompt).toContain('实现：新增 validate()')
    expect(prompt).toContain('文件：src/form.ts、src/form.test.ts')
    expect(prompt).toContain('实现时跑过：vitest form.test.ts 通过')
    expect(prompt).toContain('真实测试命令：pnpm --filter @waw/tui test')
  })

  it('asks the integrator to discover the command when none was given', () => {
    const prompt = integrationPrompt({ tree: tree(), reports: [] })
    expect(prompt).toContain('本次没有新实现')
    expect(prompt).toContain('先判断项目的真实测试命令')
    expect(prompt).toContain('最多 3 轮')
  })
})
