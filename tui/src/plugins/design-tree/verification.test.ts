import { describe, expect, it } from 'vitest'
import type { DesignTree } from '@waw/shared-types'
import type { WorkflowPrompt } from '../workflow/types.js'
import {
  buildVerificationPrompt,
  createWorkflowDesignVerifier,
  parseVerdict,
  verdictOf,
} from './verification.js'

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
    expect(prompt.agent_1?.inputs?.prompt).toContain('evidence')
    expect(prompt.out_1?.inputs).toMatchObject({ value: ['agent_1', 0], key: 'f1' })
  })

  it('parses bare and fenced verdicts, and refuses garbage', () => {
    expect(parseVerdict('{"ok":true,"missing":[],"evidence":["src/login.ts:12-25"]}')).toEqual({
      ok: true,
      missing: [],
      evidence: 'src/login.ts:12-25',
      evidencePaths: ['src/login.ts'],
    })
    expect(
      parseVerdict(
        '结论如下：\n```json\n{"ok":false,"missing":[{"nodeId":"c1","what":"没有校验"}]}\n```',
      ),
    ).toEqual({
      ok: false,
      missing: [{ nodeId: 'c1', what: '没有校验' }],
      evidencePaths: [],
    })
    expect(parseVerdict('看起来差不多')).toBeNull()
    expect(parseVerdict('{"missing":[]}')).toBeNull()
  })

  it('refuses a claimed pass with no evidence or with only nonexistent evidence paths', () => {
    const noEvidence = parseVerdict('{"ok":true,"missing":[]}')
    expect(noEvidence?.ok).toBe(false)
    expect(noEvidence?.insufficientEvidence).toBeTruthy()

    const emptyList = parseVerdict('{"ok":true,"missing":[],"evidence":[]}')
    expect(emptyList?.ok).toBe(false)
    expect(emptyList?.insufficientEvidence).toBeTruthy()

    const paths = parseVerdict(
      '{"ok":true,"missing":[],"evidence":["src/a.ts:1-5","backend/b.ts:10"]}',
    )
    expect(paths?.evidencePaths).toEqual(['src/a.ts', 'backend/b.ts'])
    expect(paths?.ok).toBe(true)

    const missing = parseVerdict('{"ok":true,"missing":[],"evidence":["src/a.ts:1-5"]}', {
      pathExists: () => false,
    })
    expect(missing?.ok).toBe(false)
    expect(missing?.insufficientEvidence).toContain('都不存在')

    const present = parseVerdict(
      '{"ok":true,"missing":[],"evidence":["src/a.ts:1-5","src/b.ts:2"]}',
      { pathExists: (path) => path === 'src/b.ts' },
    )
    expect(present?.ok).toBe(true)
  })

  it('turns a completed run into issues, never treating silence as a pass', () => {
    const result = verdictOf(tree(), {
      status: 'completed',
      outputs: {
        f1: '{"ok":true,"missing":[],"evidence":["src/login.ts:12"]}',
        // f2 produced no parseable verdict — that is a failure, not a pass.
        f2: '完成了',
      },
    })
    expect(result.ok).toBe(false)
    expect(result.checked).toBe(1)
    expect(result.issues).toEqual([expect.objectContaining({ nodeId: 'f2', code: 'no_verdict' })])
  })

  it('maps insufficient evidence to an insufficient_evidence issue', () => {
    const result = verdictOf(tree(), {
      status: 'completed',
      outputs: {
        f1: '{"ok":true,"missing":[],"evidence":["src/login.ts:12"]}',
        f2: '{"ok":true,"missing":[]}',
      },
    })
    expect(result.ok).toBe(false)
    expect(result.issues).toEqual([
      expect.objectContaining({ nodeId: 'f2', code: 'insufficient_evidence' }),
    ])

    const nonexistent = verdictOf(
      tree(),
      {
        status: 'completed',
        outputs: {
          f1: '{"ok":true,"missing":[],"evidence":["src/ghost.ts:1"]}',
          f2: '{"ok":true,"missing":[],"evidence":["src/ghost.ts:2"]}',
        },
      },
      { pathExists: () => false },
    )
    expect(nonexistent.ok).toBe(false)
    expect(nonexistent.issues.every((issue) => issue.code === 'insufficient_evidence')).toBe(true)
  })

  it('attaches missing pieces to the node that owns them', () => {
    const result = verdictOf(tree(), {
      status: 'completed',
      outputs: {
        f1: '{"ok":false,"missing":[{"nodeId":"c1","what":"只校验了空值"}]}',
        f2: '{"ok":true,"missing":[],"evidence":["src/logout.ts:3-8"]}',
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

  it('builds a graph for the given features only', () => {
    const t = tree()
    const only = t.nodes.filter((node) => node.id === 'f2')
    const { prompt, featureIds } = buildVerificationPrompt(t, only)
    expect(featureIds).toEqual(['f2'])
    expect(Object.keys(prompt).sort()).toEqual(['agent_1', 'out_1'])
    expect(prompt.agent_1?.inputs?.prompt).toContain('退出')
  })

  it('keeps the verdicts that finished when the run times out', () => {
    const result = verdictOf(tree(), {
      status: 'failed',
      error: 'run timed out after 900s',
      outputs: { f1: '{"ok":true,"missing":[],"evidence":["src/login.ts:1-5"]}' },
    })
    expect(result.ok).toBe(false)
    expect(result.features?.f1?.ok).toBe(true)
    expect(result.features?.f2?.ok).toBe(false)
    expect(result.issues).toEqual([expect.objectContaining({ nodeId: 'f2', code: 'no_verdict' })])
    expect(result.error).toContain('timed out')
  })

  it('retries only the features whose reply did not parse', async () => {
    const t = tree()
    const prompts: WorkflowPrompt[] = []
    const replies: Array<Record<string, string>> = [
      {
        f1: '这不是 JSON',
        f2: '{"ok":true,"missing":[],"evidence":["src/logout.ts:3-8"]}',
      },
      { f1: '{"ok":true,"missing":[],"evidence":["src/login.ts:1-5"]}' },
    ]
    let batch = 0
    const verifier = createWorkflowDesignVerifier(() => ({
      start(input) {
        prompts.push(input.prompt)
        batch = prompts.length - 1
        return { id: `run-${batch + 1}` }
      },
      async wait() {
        return { status: 'completed', outputs: replies[batch] }
      },
    }))
    const started = await verifier.start(t, 's1')
    if (!started.ok) throw new Error(started.error)
    const outcome = await started.result
    expect(prompts).toHaveLength(2)
    expect(Object.keys(prompts[1]!).sort()).toEqual(['agent_1', 'out_1'])
    expect(outcome.ok).toBe(true)
    expect(outcome.checked).toBe(2)
    expect(outcome.features?.f1?.ok).toBe(true)
  })
})
