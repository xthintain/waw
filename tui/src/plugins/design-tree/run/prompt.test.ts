import { describe, expect, it } from 'vitest'
import type { DesignNode, DesignTree } from '@waw/shared-types'
import { IMPLEMENT_SYSTEM, INTEGRATE_SYSTEM, implementPrompt, integrationRules } from './prompt.js'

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
    expect(prompt).toContain('本节点是原子计划')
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
    expect(IMPLEMENT_SYSTEM).toContain('执行树')
    expect(IMPLEMENT_SYSTEM).toContain('原子计划')
    expect(INTEGRATE_SYSTEM).toContain('执行树')
    expect(INTEGRATE_SYSTEM).toContain('原子计划')
    expect(INTEGRATE_SYSTEM).toContain('真实测试命令')
  })
})

describe('integrationRules', () => {
  it('leaves a reports placeholder and names the explicit test command', () => {
    const prompt = integrationRules({
      tree: tree(),
      testCommand: 'pnpm --filter @waw/tui test',
    })
    expect(prompt).toContain('本次已实现的节点')
    expect(prompt).toContain('{{reports}}')
    expect(prompt).toContain('真实测试命令：pnpm --filter @waw/tui test')
    // The JSON contract stays at the very end, after the reports AgentDag adds.
    expect(prompt.trimEnd().endsWith('"failures": "<关键失败输出>"}')).toBe(true)
  })

  it('asks the integrator to discover the command when none was given', () => {
    const prompt = integrationRules({ tree: tree() })
    expect(prompt).toContain('{{reports}}')
    expect(prompt).toContain('先判断项目的真实测试命令')
    expect(prompt).toContain('最多 3 轮')
  })
})
