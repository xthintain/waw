import { describe, expect, it } from 'vitest'
import type { DesignTree } from '@waw/shared-types'
import { buildVerificationPrompt, parseVerdict, verdictOf } from './verification.js'

const AT = '2026-01-01T00:00:00.000Z'

function tree(): DesignTree {
  return {
    id: 't1',
    sessionId: 's1',
    title: '项目',
    status: 'active',
    revision: 4,
    createdAt: AT,
    updatedAt: AT,
    nodes: [
      {
        id: 'm1',
        parentId: null,
        kind: 'module',
        title: '模块',
        tag: 'm',
        status: 'done',
        order: 0,
        createdAt: AT,
        updatedAt: AT,
      },
      {
        id: 'f1',
        parentId: 'm1',
        kind: 'feature',
        title: '登录',
        tag: 'f1',
        status: 'done',
        order: 0,
        createdAt: AT,
        updatedAt: AT,
      },
      {
        id: 'c1',
        parentId: 'f1',
        kind: 'capability',
        title: '校验',
        tag: '空值/格式',
        status: 'done',
        order: 0,
        createdAt: AT,
        updatedAt: AT,
      },
      {
        id: 'f2',
        parentId: 'm1',
        kind: 'feature',
        title: '退出',
        tag: 'f2',
        status: 'done',
        order: 1,
        createdAt: AT,
        updatedAt: AT,
      },
      {
        id: 'c2',
        parentId: 'f2',
        kind: 'capability',
        title: '清理会话',
        tag: '删除 token',
        status: 'done',
        order: 0,
        createdAt: AT,
        updatedAt: AT,
      },
    ],
  }
}

describe('design verification', () => {
  it('builds one Agent + Output pair per feature, keyed by node id', () => {
    const { prompt, featureIds } = buildVerificationPrompt(tree())
    expect(featureIds).toEqual(['f1', 'f2'])
    expect(Object.keys(prompt).sort()).toEqual(['agent_1', 'agent_2', 'out_1', 'out_2'])
    expect(prompt.agent_1?.inputs?.prompt).toContain('校验')
    expect(prompt.agent_1?.inputs?.prompt).toContain('空值/格式')
    expect(prompt.out_1?.inputs).toMatchObject({ value: ['agent_1', 0], key: 'f1' })
  })

  it('parses bare and fenced verdicts, and refuses garbage', () => {
    expect(parseVerdict('{"ok":true,"missing":[]}')).toEqual({ ok: true, missing: [] })
    expect(
      parseVerdict(
        '结论如下：\n```json\n{"ok":false,"missing":[{"nodeId":"c1","what":"没有校验"}]}\n```',
      ),
    ).toEqual({ ok: false, missing: [{ nodeId: 'c1', what: '没有校验' }] })
    expect(parseVerdict('看起来差不多')).toBeNull()
    expect(parseVerdict('{"missing":[]}')).toBeNull()
  })

  it('turns a completed run into issues, never treating silence as a pass', () => {
    const result = verdictOf(tree(), {
      status: 'completed',
      outputs: {
        f1: '{"ok":true,"missing":[],"evidence":"src/login.ts:12"}',
        // f2 produced no parseable verdict — that is a failure, not a pass.
        f2: '完成了',
      },
    })
    expect(result.ok).toBe(false)
    expect(result.checked).toBe(1)
    expect(result.issues).toEqual([expect.objectContaining({ nodeId: 'f2', code: 'no_verdict' })])
  })

  it('attaches missing pieces to the node that owns them', () => {
    const result = verdictOf(tree(), {
      status: 'completed',
      outputs: {
        f1: '{"ok":false,"missing":[{"nodeId":"c1","what":"只校验了空值"}]}',
        f2: '{"ok":true,"missing":[]}',
      },
    })
    expect(result.ok).toBe(false)
    expect(result.issues[0]).toMatchObject({ nodeId: 'c1', code: 'not_implemented' })
    expect(result.issues[0]?.message).toContain('只校验了空值')
  })

  it('reports a failed run as no verdict', () => {
    const result = verdictOf(tree(), { status: 'failed', error: 'timeout' })
    expect(result.ok).toBe(false)
    expect(result.issues[0]?.code).toBe('no_verdict')
    expect(result.issues[0]?.message).toContain('timeout')
  })
})
