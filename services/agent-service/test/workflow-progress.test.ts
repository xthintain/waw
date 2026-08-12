import { describe, expect, it } from 'vitest'
import {
  createInitialProgress,
  markNodeCompleted,
  markNodeFailed,
  markNodeRunning,
  snapshotFromNodes,
  type ProgressSnapshot,
} from '../src/workflow/runner/run-progress'
import { executeWorkflowGraph, type ExecuteGraphInput } from '../src/workflow/runner/execute-graph'
import type { WorkflowPrompt } from '@waw/shared-types'

const prompt: WorkflowPrompt = {
  '1': { class_type: 'InputText', inputs: { text: 'a' } },
  '2': { class_type: 'Output', inputs: { value: ['1', 0] } },
}

describe('run-progress', () => {
  it('初始化全部 pending', () => {
    const nodes = createInitialProgress(['1', '2'], prompt)
    expect(nodes.map((n) => n.status)).toEqual(['pending', 'pending'])
    expect(snapshotFromNodes(nodes).progress).toEqual({ done: 0, total: 2 })
  })

  it('running → completed 推进 done', () => {
    const nodes = createInitialProgress(['1', '2'], prompt)
    let s = markNodeRunning(nodes, '1')
    expect(s.currentNodeId).toBe('1')
    expect(s.nodes[0]!.status).toBe('running')
    s = markNodeCompleted(s.nodes, '1')
    expect(s.progress).toEqual({ done: 1, total: 2 })
  })

  it('failed 后跳过后续', () => {
    let nodes = createInitialProgress(['1', '2'], prompt)
    nodes = markNodeRunning(nodes, '1').nodes
    const s = markNodeFailed(nodes, '1', 'boom')
    expect(s.nodes[0]!.status).toBe('failed')
    expect(s.nodes[0]!.error).toBe('boom')
    expect(s.nodes[1]!.status).toBe('skipped')
  })

  it('executeWorkflowGraph 在节点运行和完成时触发 onProgress', async () => {
    const snapshots: ProgressSnapshot[] = []
    const result = await executeWorkflowGraph({
      runId: 'run-progress-test',
      userId: 'u1',
      sessionId: 's1',
      prompt,
      order: ['1', '2'],
      network: 'deny',
      sandboxRoot: '/tmp',
      signal: new AbortController().signal,
      agentRunner: {} as ExecuteGraphInput['agentRunner'],
      memory: {} as ExecuteGraphInput['memory'],
      tools: {} as ExecuteGraphInput['tools'],
      toolExecutor: {} as ExecuteGraphInput['toolExecutor'],
      onProgress: (snapshot) => snapshots.push(snapshot),
    })

    expect(result.status).toBe('completed')
    expect(snapshots.map((s) => s.nodes.map((n) => n.status))).toEqual([
      ['running', 'pending'],
      ['completed', 'pending'],
      ['completed', 'running'],
      ['completed', 'completed'],
    ])
    expect(snapshots.at(-1)?.progress).toEqual({ done: 2, total: 2 })
  })
})
