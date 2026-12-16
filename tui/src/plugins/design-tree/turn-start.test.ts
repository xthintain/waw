import { describe, expect, it } from 'vitest'
import type { DesignIssue, DesignTree } from '@waw/shared-types'
import {
  createDesignTurnStart,
  designSnapshotText,
  DESIGN_SNAPSHOT_TAG,
  LEGACY_DESIGN_SNAPSHOT_TAG,
} from './turn-start.js'
import type { TurnStartInput } from '../../agent/pipelines.js'

function tree(patch: Partial<DesignTree> = {}): DesignTree {
  return {
    id: 'tree-1',
    sessionId: 's1',
    title: '登录改造',
    status: 'active',
    nodes: [
      {
        id: 'n1',
        parentId: null,
        kind: 'feature',
        title: '登录',
        tag: '## 概述\n登录',
        status: 'pending',
        order: 0,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    revision: 3,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...patch,
  }
}

function verification(issues: DesignIssue[]): DesignTree['verification'] {
  return {
    status: 'failed',
    at: '2026-01-01T00:00:00.000Z',
    revision: 3,
    checked: 0,
    issues,
  }
}

function snapshotCount(input: TurnStartInput): number {
  return input.messages.filter(
    (message) =>
      typeof message.content === 'string' && message.content.startsWith(DESIGN_SNAPSHOT_TAG),
  ).length
}

describe('designSnapshotText', () => {
  it('tells the model to confirm a finished node itself', () => {
    const text = designSnapshotText(tree(), 'fp')
    expect(text).toContain('confirm_node')
    expect(text).not.toContain('等用户在副栏确认')
  })

  it('tells the model an interrupted verification still needs one', () => {
    const text = designSnapshotText(
      tree({
        verification: verification([
          { code: 'interrupted', message: '上次完整性验证在运行中被中断，没有结论' },
        ]),
      }),
      'fp',
    )
    expect(text).toContain('上次完整性验证被中断')
    expect(text).toContain('重新 verify')
    expect(text).not.toContain('issues')
  })

  it('reports a real failed verdict with its issue count', () => {
    const text = designSnapshotText(
      tree({
        verification: verification([
          { nodeId: 'n1', code: 'not_implemented', message: '没有对应实现' },
        ]),
      }),
      'fp',
    )
    expect(text).toContain('验证: failed')
    expect(text).toContain('1 issues')
    expect(text).not.toContain('被中断')
  })

  it('tells the model an interrupted parallel execution can be rerun', () => {
    const text = designSnapshotText(
      tree({
        execution: {
          id: 'run-1',
          status: 'interrupted',
          startedAt: '2026-01-01T00:00:00.000Z',
          maxConcurrent: 3,
          entries: [],
        },
      }),
      'fp',
    )
    expect(text).toContain('上次并行实现被中断')
    expect(text).toContain('cmd::design::run')
  })
})

describe('createDesignTurnStart', () => {
  it('injects the interrupted note once and replaces the old snapshot', async () => {
    const stage = createDesignTurnStart(async () =>
      tree({
        verification: verification([
          { code: 'interrupted', message: '上次完整性验证在运行中被中断，没有结论' },
        ]),
      }),
    )
    const base: TurnStartInput = {
      round: 1,
      messages: [{ role: 'user', content: '继续' }],
      sessionId: 's1',
    }
    const first = await stage.stage(base, (input) => input)
    expect(snapshotCount(first)).toBe(1)
    const snapshot = first.messages.find(
      (message) =>
        typeof message.content === 'string' && message.content.startsWith(DESIGN_SNAPSHOT_TAG),
    )
    expect(snapshot?.content).toContain('重新 verify')

    const second = await stage.stage({ ...base, messages: first.messages }, (input) => input)
    expect(snapshotCount(second)).toBe(1)
  })

  it('replaces a legacy snapshot tag with the renamed one', async () => {
    expect(DESIGN_SNAPSHOT_TAG).toBe('[系统·执行树快照]')
    expect(LEGACY_DESIGN_SNAPSHOT_TAG).toBe('[系统·设计树快照]')
    const stage = createDesignTurnStart(async () => tree())
    const legacy: TurnStartInput = {
      round: 1,
      messages: [
        { role: 'user', content: '继续' },
        { role: 'user', content: `${LEGACY_DESIGN_SNAPSHOT_TAG} 登录改造\n快照: old` },
      ],
      sessionId: 's1',
    }
    const out = await stage.stage(legacy, (value) => value)
    expect(snapshotCount(out)).toBe(1)
    expect(
      out.messages.some(
        (message) =>
          typeof message.content === 'string' &&
          message.content.startsWith(LEGACY_DESIGN_SNAPSHOT_TAG),
      ),
    ).toBe(false)
  })

  it('leaves a finished tree out of the conversation', async () => {
    const stage = createDesignTurnStart(async () => tree({ status: 'done' }))
    const input: TurnStartInput = {
      round: 1,
      messages: [{ role: 'user', content: '看看' }],
      sessionId: 's1',
    }
    const out = await stage.stage(input, (value) => value)
    expect(out).toBe(input)
  })
})
