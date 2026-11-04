import { describe, expect, it } from 'vitest'
import type { ToolHookReport } from '@waw/shared-types'
import { batchHookBadge } from './tool-hooks'
import type { ToolCard } from '../types'

function tool(hooks?: ToolHookReport[]): ToolCard {
  return {
    id: Math.random().toString(36).slice(2),
    name: 'fs::write_file',
    description: '写入探针文件',
    status: 'done',
    args: '',
    result: '',
    ...(hooks ? { hooks } : {}),
  }
}

function report(over: Partial<ToolHookReport>): ToolHookReport {
  return {
    pluginId: 'hook:syntax-guard',
    name: 'SyntaxGuard',
    status: 'pass',
    inject: false,
    summary: '通过 · 无语法错误',
    ...over,
  }
}

describe('batchHookBadge', () => {
  it('shows nothing for a batch without guard reports', () => {
    expect(batchHookBadge([])).toBeNull()
    expect(batchHookBadge([tool()])).toBeNull()
  })

  it('summarizes passes when every report is clean', () => {
    const badge = batchHookBadge([
      tool([report({}), report({ pluginId: 'hook:line-count-guard', name: 'LineCountGuard' })]),
    ])
    expect(badge).toMatchObject({ tone: 'pass', label: 'Hook 2 通过' })
  })

  it('surfaces failures from any tool in the batch', () => {
    const failed = report({ status: 'fail', inject: true, summary: '语法错误 · 1 条' })
    const badge = batchHookBadge([tool([report({}), report({})]), tool([failed])])
    expect(badge).toMatchObject({ tone: 'fail', label: 'Hook 1 问题' })
    expect(badge?.title).toContain('SyntaxGuard: 语法错误 · 1 条')
  })

  it('treats an injected report as a problem even without a fail status', () => {
    const badge = batchHookBadge([tool([report({ inject: true })])])
    expect(badge).toMatchObject({ tone: 'fail', label: 'Hook 1 问题' })
  })
})
