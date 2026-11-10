// 子 agent 工具块：合法结果走专属卡，解析失败回落通用工具卡。
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AssistantMessageBody } from '../src/components/chat/AssistantMessageBody'
import type { AssistantBlock } from '../src/lib/assistant-blocks'
import type { ToolRun } from '../src/lib/tool-run'

function subagentRun(text: string): ToolRun {
  return {
    callId: 'call-sub-1',
    tool: 'cmd::subagent',
    args: { task: { prompt: '检查依赖' } },
    status: 'success',
    startedAt: 1,
    finishedAt: 1_500,
    result: { content: [{ type: 'text', text }] },
  }
}

function blocks(run: ToolRun): AssistantBlock[] {
  return [{ kind: 'tool', run }]
}

describe('SubagentCard', () => {
  it('前台结果：任务数、成功/失败与各任务正文', () => {
    const run = subagentRun(
      JSON.stringify({
        count: 2,
        results: [
          { id: 't1', ok: true, text: '完成 A' },
          { id: 't2', ok: false, error: '模型超时' },
        ],
      }),
    )
    render(<AssistantMessageBody blocks={blocks(run)} streaming={false} />)

    expect(screen.getByText('子 agent')).toBeTruthy()
    expect(screen.getByText('2 个任务 · 1 成功 · 1 失败')).toBeTruthy()
    expect(screen.getByText('完成 A')).toBeTruthy()
    expect(screen.getByText('模型超时')).toBeTruthy()
    expect(screen.getByText('有失败')).toBeTruthy()
  })

  it('后台派发：显示 runId 与「任务已提交」', () => {
    const run = subagentRun(
      JSON.stringify({
        action: 'run',
        background: true,
        runId: 'run-42',
        submitted: true,
        count: 3,
      }),
    )
    render(<AssistantMessageBody blocks={blocks(run)} streaming={false} />)

    expect(screen.getByText('3 个任务已提交')).toBeTruthy()
    expect(screen.getByText('run-42')).toBeTruthy()
    expect(screen.getByText(/完成后会自动唤醒本会话续跑/)).toBeTruthy()
  })

  it('结果不是 JSON 时回落通用工具卡', () => {
    const run = subagentRun('子 agent 结果已截断')
    render(<AssistantMessageBody blocks={blocks(run)} streaming={false} />)

    expect(screen.queryByText('子 agent')).toBeNull()
    expect(screen.getByText('subagent')).toBeTruthy()
  })
})
