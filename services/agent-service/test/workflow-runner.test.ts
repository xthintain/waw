import { describe, expect, it, vi } from 'vitest'
import { InMemoryConversationMemory } from '../src/business/conversation-memory'
import { InMemorySessionStore } from '../src/business/session-store'
import { ToolRegistry } from '../src/business/tools/tool-registry'
import { ToolExecutor } from '../src/business/tools/tool-executor'
import { WorkflowRunnerService } from '../src/workflow/runner/workflow-runner.service'
import { rootLogger } from '../src/shared/logger'
import type { AgentRunner } from '../src/agents/agent-runner'
import type { WorkflowPrompt } from '@waw/shared-types'

process.env.WORKFLOW_INLINE = '1'

function fakeAgentRunner(): AgentRunner {
  return {
    async *run() {
      yield { type: 'token', text: 'pong', requestId: 'r' }
      yield { type: 'done', requestId: 'r' }
    },
  } as unknown as AgentRunner
}

describe('WorkflowRunnerService', () => {
  it('绑定 session 执行 InputText→Output，并写入 UI memory', async () => {
    process.env.WORKFLOW_CLEAN_RUN_DIR = '1'
    const sessions = new InMemorySessionStore()
    const session = await sessions.create('u1', 'wf-test')
    const memory = new InMemoryConversationMemory()
    const tools = new ToolRegistry()
    const toolExecutor = new ToolExecutor(tools, rootLogger.child({ module: 'test-tools' }))
    const runner = new WorkflowRunnerService(
      fakeAgentRunner(),
      tools,
      toolExecutor,
      memory,
      sessions,
    )

    const prompt: WorkflowPrompt = {
      '1': { class_type: 'InputText', inputs: { text: 'hello-wf' } },
      '2': { class_type: 'Output', inputs: { value: ['1', 0] } },
    }

    const created = await runner.createRun('u1', { sessionId: session.id, prompt })
    expect(created.sessionId).toBe(session.id)
    expect(created.status).toBe('queued')

    // 等待异步执行完成
    let final = await runner.getRun('u1', created.id)
    for (let i = 0; i < 40 && final && final.status === 'running'; i++) {
      await new Promise((r) => setTimeout(r, 25))
      final = await runner.getRun('u1', created.id)
    }
    // queued may flip quickly
    for (
      let i = 0;
      i < 40 && final && (final.status === 'queued' || final.status === 'running');
      i++
    ) {
      await new Promise((r) => setTimeout(r, 25))
      final = await runner.getRun('u1', created.id)
    }

    expect(final?.status).toBe('completed')
    expect(final?.outputs?.['2']).toBe('hello-wf')
    expect(final?.progress).toEqual({ done: 2, total: 2 })
    expect(final?.nodes?.map((n) => n.status)).toEqual(['completed', 'completed'])
  })

  it('缺少 sessionId 抛错', async () => {
    const sessions = new InMemorySessionStore()
    const runner = new WorkflowRunnerService(
      fakeAgentRunner(),
      new ToolRegistry(),
      new ToolExecutor(new ToolRegistry(), rootLogger),
      new InMemoryConversationMemory(),
      sessions,
    )
    await expect(
      runner.createRun('u1', {
        sessionId: 'missing',
        prompt: { '1': { class_type: 'InputText', inputs: { text: 'x' } } },
      }),
    ).rejects.toThrow(/session not found/)
  })
})

// silence unused
void vi
