import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ToolExecutionCard } from '../src/components/ToolExecutionCard'
import type { ToolRun } from '../src/lib/tool-run'

describe('ToolExecutionCard hook 展示', () => {
  it('未展开时也显示 SyntaxGuard / LineCountGuard 状态', () => {
    const run: ToolRun = {
      callId: 'c1',
      tool: 'fs::write_file',
      args: { path: 'a.ts' },
      status: 'success',
      startedAt: 1,
      finishedAt: 2,
      result: {
        content: [{ type: 'text', text: 'ok' }],
        hooks: [
          {
            pluginId: 'hook:syntax-guard',
            name: 'SyntaxGuard',
            status: 'pass',
            inject: false,
            summary: '通过 · 无语法错误',
          },
          {
            pluginId: 'hook:line-count-guard',
            name: 'LineCountGuard',
            status: 'pass',
            inject: false,
            summary: '通过 · 12 行',
          },
        ],
      },
    }
    render(<ToolExecutionCard run={run} streaming={false} />)
    expect(screen.getByText('SyntaxGuard')).toBeTruthy()
    expect(screen.getByText('LineCountGuard')).toBeTruthy()
    expect(screen.getByText('通过 · 12 行')).toBeTruthy()
    expect(screen.queryByText('已注入')).toBeNull()
  })

  it('注入时标记已注入', () => {
    const run: ToolRun = {
      callId: 'c2',
      tool: 'fs::write_file',
      args: { path: 'big.ts' },
      status: 'success',
      startedAt: 1,
      finishedAt: 2,
      result: {
        content: [{ type: 'text', text: 'ok' }],
        hooks: [
          {
            pluginId: 'hook:line-count-guard',
            name: 'LineCountGuard',
            status: 'fail',
            inject: true,
            summary: '超限 · 1001 行',
          },
        ],
      },
    }
    render(<ToolExecutionCard run={run} streaming={false} />)
    expect(screen.getByText('已注入')).toBeTruthy()
    expect(screen.getByText('超限 · 1001 行')).toBeTruthy()
  })
})
