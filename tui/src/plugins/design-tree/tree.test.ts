import { describe, expect, it } from 'vitest'
import type { DesignTree } from '@waw/shared-types'
import {
  addNode,
  closeGate,
  completeNode,
  confirmNodes,
  createDesignTree,
  deleteNode,
  featureFingerprint,
  moveNode,
  nextNode,
  nodeById,
  rejectNode,
  startNode,
  structuralIssues,
  updateNode,
} from './tree.js'

const AT = '2026-01-01T00:00:00.000Z'

function empty(): DesignTree {
  const created = createDesignTree({ id: 'tree', sessionId: 's1', title: '项目', at: AT })
  if (!created.ok) throw new Error(created.error)
  return created.tree
}

function withNodes(): { tree: DesignTree; moduleId: string; featureId: string; capId: string } {
  let tree = empty()
  let r = addNode(tree, {
    id: 'm1',
    parentId: null,
    kind: 'module',
    title: '账户模块',
    tag: '注册、登录、会话',
    at: AT,
  })
  if (!r.ok) throw new Error(r.error)
  tree = r.tree
  r = addNode(tree, {
    id: 'f1',
    parentId: 'm1',
    kind: 'feature',
    title: '登录',
    tag: '账号密码登录；验收：错误提示与跳转正确',
    at: AT,
  })
  if (!r.ok) throw new Error(r.error)
  tree = r.tree
  r = addNode(tree, {
    id: 'c1',
    parentId: 'f1',
    kind: 'capability',
    title: '表单校验',
    tag: '空值/长度/格式；验收：单测覆盖三种失败',
    at: AT,
  })
  if (!r.ok) throw new Error(r.error)
  return { tree: r.tree, moduleId: 'm1', featureId: 'f1', capId: 'c1' }
}

describe('design tree rules', () => {
  it('requires a title and a tag on every node', () => {
    const tree = empty()
    expect(
      addNode(tree, { id: 'x', parentId: null, kind: 'module', title: ' ', tag: 't', at: AT }),
    ).toEqual({ ok: false, error: '节点标题不能为空' })
    const noTag = addNode(tree, {
      id: 'x',
      parentId: null,
      kind: 'module',
      title: 'A',
      tag: '  ',
      at: AT,
    })
    expect(noTag.ok).toBe(false)
    expect(noTag.ok ? '' : noTag.error).toContain('tag')
  })

  it('enforces module → feature → capability/description', () => {
    const tree = empty()
    expect(
      addNode(tree, { id: 'f', parentId: null, kind: 'feature', title: 'F', tag: 't', at: AT }).ok,
    ).toBe(false)
    const { tree: built } = withNodes()
    const bad = addNode(built, {
      id: 'x',
      parentId: 'm1',
      kind: 'capability',
      title: 'C',
      tag: 't',
      at: AT,
    })
    expect(bad.ok).toBe(false)
    const nestedModule = addNode(built, {
      id: 'm2',
      parentId: 'm1',
      kind: 'module',
      title: '子模块',
      tag: 't',
      at: AT,
    })
    expect(nestedModule.ok).toBe(true)
  })

  it('bumps revision only for node changes', () => {
    const { tree } = withNodes()
    expect(tree.revision).toBe(3)
    const updated = updateNode(tree, { nodeId: 'c1', tag: '新验收', at: AT })
    expect(updated.ok && updated.tree.revision).toBe(4)
  })

  it('lets the model park a finished node, then confirm it separately', () => {
    const { tree } = withNodes()
    const started = startNode(tree, { nodeId: 'c1', at: AT })
    if (!started.ok) throw new Error(started.error)
    expect(started.tree.currentNodeId).toBe('c1')
    const done = completeNode(started.tree, { nodeId: 'c1', note: '已加校验', at: AT })
    if (!done.ok) throw new Error(done.error)
    expect(nodeById(done.tree, 'c1')?.status).toBe('awaiting_confirmation')
    expect(nodeById(done.tree, 'c1')?.note).toBe('已加校验')

    // Re-completing cannot skip confirmation; only confirmNodes produces `done`.
    expect(completeNode(done.tree, { nodeId: 'c1', at: AT }).ok).toBe(false)
    const confirmed = confirmNodes(done.tree, { nodeIds: ['c1'], at: AT })
    if (!confirmed.ok) throw new Error(confirmed.error)
    expect(nodeById(confirmed.tree, 'c1')?.status).toBe('done')
    expect(nodeById(confirmed.tree, 'c1')?.confirmedAt).toBe(AT)
  })

  it('confirms a batch atomically, bumps once, and treats done ids as no-ops', () => {
    const { tree } = withNodes()
    const second = addNode(tree, {
      id: 'c2',
      parentId: 'f1',
      kind: 'capability',
      title: '错误提示',
      tag: '错误文案与位置',
      at: AT,
    })
    if (!second.ok) throw new Error(second.error)
    const awaiting: DesignTree = {
      ...second.tree,
      nodes: second.tree.nodes.map((node) =>
        node.id === 'c1' || node.id === 'c2'
          ? { ...node, status: 'awaiting_confirmation' as const }
          : node,
      ),
    }
    const before = awaiting.revision
    const confirmed = confirmNodes(awaiting, { nodeIds: ['c1', 'c2', 'c1'], at: AT })
    if (!confirmed.ok) throw new Error(confirmed.error)
    expect(nodeById(confirmed.tree, 'c1')?.status).toBe('done')
    expect(nodeById(confirmed.tree, 'c2')?.status).toBe('done')
    expect(confirmed.tree.revision).toBe(before + 1)

    // A replayed result does not rewrite or bump again.
    const replay = confirmNodes(confirmed.tree, { nodeIds: ['c1', 'c2'], at: AT })
    if (!replay.ok) throw new Error(replay.error)
    expect(replay.tree.revision).toBe(confirmed.tree.revision)

    // One unknown id rejects the whole batch; one wrong status names the node.
    const missing = confirmNodes(confirmed.tree, { nodeIds: ['c1', 'missing'], at: AT })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error).toContain('missing')
    const wrong = confirmNodes(tree, { nodeIds: ['c1'], at: AT })
    expect(wrong.ok).toBe(false)
    if (!wrong.ok) expect(wrong.error).toContain('当前 pending')
    expect(confirmNodes(tree, { nodeIds: [], at: AT }).ok).toBe(false)
  })

  it('allows one in_progress branch and no new branch while one awaits confirmation', () => {
    const { tree } = withNodes()
    const first = startNode(tree, { nodeId: 'c1', at: AT })
    if (!first.ok) throw new Error(first.error)
    const second = startNode(first.tree, { nodeId: 'f1', at: AT })
    expect(second.ok).toBe(false)
    expect(second.ok ? '' : second.error).toContain('一次只推进一个分支')

    const awaiting = completeNode(first.tree, { nodeId: 'c1', at: AT })
    if (!awaiting.ok) throw new Error(awaiting.error)
    const other = startNode(awaiting.tree, { nodeId: 'f1', at: AT })
    expect(other.ok).toBe(false)
    expect(other.ok ? '' : other.error).toContain('等确认')
  })

  it('sends a rejected node back to work with the reason', () => {
    const { tree } = withNodes()
    const started = startNode(tree, { nodeId: 'c1', at: AT })
    if (!started.ok) throw new Error(started.error)
    const awaiting = completeNode(started.tree, { nodeId: 'c1', at: AT })
    if (!awaiting.ok) throw new Error(awaiting.error)
    const rejected = rejectNode(awaiting.tree, { nodeId: 'c1', note: '只校验了空值', at: AT })
    if (!rejected.ok) throw new Error(rejected.error)
    const node = nodeById(rejected.tree, 'c1')
    expect(node?.status).toBe('in_progress')
    expect(node?.note).toContain('只校验了空值')
    expect(rejected.tree.currentNodeId).toBe('c1')
  })

  it('sends a confirmed node back to pending when its plan changes', () => {
    const { tree } = withNodes()
    const started = startNode(tree, { nodeId: 'c1', at: AT })
    if (!started.ok) throw new Error(started.error)
    const awaiting = completeNode(started.tree, { nodeId: 'c1', at: AT })
    if (!awaiting.ok) throw new Error(awaiting.error)
    const confirmed = confirmNodes(awaiting.tree, { nodeIds: ['c1'], at: AT })
    if (!confirmed.ok) throw new Error(confirmed.error)
    expect(nodeById(confirmed.tree, 'c1')?.status).toBe('done')

    // The user changed the idea: editing the tag must invalidate the agreement.
    const revised = updateNode(confirmed.tree, {
      nodeId: 'c1',
      tag: '改成先校验格式再校验长度',
      at: AT,
    })
    if (!revised.ok) throw new Error(revised.error)
    const node = nodeById(revised.tree, 'c1')
    expect(node?.status).toBe('pending')
    expect(node?.confirmedAt).toBeUndefined()
    expect(node?.note).toContain('计划已更新')
    expect(revised.tree.currentNodeId).toBeUndefined()
  })

  it('deletes a subtree and forgets a deleted current node', () => {
    const { tree } = withNodes()
    const started = startNode(tree, { nodeId: 'c1', at: AT })
    if (!started.ok) throw new Error(started.error)
    const deleted = deleteNode(started.tree, { nodeId: 'f1', at: AT })
    if (!deleted.ok) throw new Error(deleted.error)
    expect(deleted.deleted).toBe(2)
    expect(deleted.tree.nodes.map((node) => node.id)).toEqual(['m1'])
    expect(deleted.tree.currentNodeId).toBeUndefined()
  })

  it('refuses to move a node under its own descendant', () => {
    const { tree } = withNodes()
    const moved = moveNode(tree, { nodeId: 'm1', parentId: 'f1', at: AT })
    expect(moved.ok).toBe(false)
    expect(moved.ok ? '' : moved.error).toContain('后代')
  })

  it('offers the next leaf-first node, and nothing while a branch is open', () => {
    const { tree } = withNodes()
    // c1 is the only leaf under f1; m1 has pending children so it is not next.
    expect(nextNode(tree)?.id).toBe('c1')
    const started = startNode(tree, { nodeId: 'c1', at: AT })
    if (!started.ok) throw new Error(started.error)
    expect(nextNode(started.tree)).toBeNull()
  })

  it('reports structural problems before any model call', () => {
    let tree = empty()
    let r = addNode(tree, {
      id: 'm1',
      parentId: null,
      kind: 'module',
      title: 'M',
      tag: 't',
      at: AT,
    })
    if (!r.ok) throw new Error(r.error)
    tree = r.tree
    r = addNode(tree, { id: 'f1', parentId: 'm1', kind: 'feature', title: 'F', tag: 't', at: AT })
    if (!r.ok) throw new Error(r.error)
    tree = r.tree
    r = addNode(tree, { id: 'f2', parentId: 'm1', kind: 'feature', title: 'f', tag: 't', at: AT })
    if (!r.ok) throw new Error(r.error)
    tree = r.tree
    const codes = structuralIssues(tree).map((issue) => issue.code)
    expect(codes).toContain('missing_children')
    expect(codes).toContain('duplicate_title')
    expect(codes).toContain('unfinished')
  })

  it('gates close on confirmation, a passing verification, and the exact revision', () => {
    const { tree } = withNodes()
    expect(closeGate(tree)).toContain('未确认完成')

    const allDone = tree.nodes.reduce<DesignTree>((current, node) => {
      const started = startNode(current, { nodeId: node.id, at: AT })
      if (!started.ok) return current
      const awaiting = completeNode(started.tree, { nodeId: node.id, at: AT })
      if (!awaiting.ok) return current
      const confirmed = confirmNodes(awaiting.tree, { nodeIds: [node.id], at: AT })
      return confirmed.ok ? confirmed.tree : current
    }, tree)
    expect(allDone.nodes.every((node) => node.status === 'done')).toBe(true)
    expect(closeGate(allDone)).toContain('完整性验证')

    const passed: DesignTree = {
      ...allDone,
      verification: {
        status: 'passed',
        at: AT,
        revision: allDone.revision,
        checked: 1,
        issues: [],
      },
    }
    expect(closeGate(passed)).toBeNull()
    const stale: DesignTree = { ...passed, revision: passed.revision + 1 }
    expect(closeGate(stale)).toContain('重新 verify')
  })

  it('blocks close on a failed integration test and a changed landing-point code digest', () => {
    const { tree } = withNodes()
    const allDone = tree.nodes.reduce<DesignTree>((current, node) => {
      const started = startNode(current, { nodeId: node.id, at: AT })
      if (!started.ok) return current
      const awaiting = completeNode(started.tree, { nodeId: node.id, at: AT })
      if (!awaiting.ok) return current
      const confirmed = confirmNodes(awaiting.tree, { nodeIds: [node.id], at: AT })
      return confirmed.ok ? confirmed.tree : current
    }, tree)
    const passed: DesignTree = {
      ...allDone,
      verification: {
        status: 'passed',
        at: AT,
        revision: allDone.revision,
        checked: 1,
        issues: [],
        codeDigest: 'digest-a',
      },
    }
    expect(closeGate(passed, { currentCodeDigest: 'digest-a' })).toBeNull()
    expect(closeGate(passed, { currentCodeDigest: 'digest-b' })).toContain(
      '重新 cmd::design::verify',
    )
    expect(closeGate(passed, { currentCodeDigest: undefined })).toContain(
      '重新 cmd::design::verify',
    )
    // Old trees recorded no code digest: they stay closable.
    const legacy: DesignTree = {
      ...passed,
      verification: {
        status: 'passed',
        at: AT,
        revision: allDone.revision,
        checked: 1,
        issues: [],
      },
    }
    expect(closeGate(legacy, { currentCodeDigest: 'digest-b' })).toBeNull()
    const failedTest: DesignTree = {
      ...passed,
      execution: {
        id: 'exec-1',
        status: 'failed',
        startedAt: AT,
        maxConcurrent: 1,
        entries: [],
        test: { status: 'failed', command: 'pnpm test', summary: 'red' },
      },
    }
    expect(closeGate(failedTest, { currentCodeDigest: 'digest-a' })).toContain('集成测试未通过')
    expect(
      structuralIssues(failedTest).some(
        (issue) => issue.code === 'integration_test_failed' && issue.nodeId === '',
      ),
    ).toBe(true)
    const passedTest: DesignTree = {
      ...failedTest,
      execution: {
        ...failedTest.execution!,
        test: { status: 'passed', command: 'pnpm test', summary: 'green' },
      },
    }
    expect(closeGate(passedTest, { currentCodeDigest: 'digest-a' })).toBeNull()
    expect(
      structuralIssues(passedTest).some((issue) => issue.code === 'integration_test_failed'),
    ).toBe(false)
  })
})

describe('dependencies', () => {
  function withTwoCapabilities(): DesignTree {
    const { tree } = withNodes()
    const second = addNode(tree, {
      id: 'c2',
      parentId: 'f1',
      kind: 'capability',
      title: '错误提示',
      tag: '错误文案与位置',
      dependsOn: ['c1', ' c1 ', ''],
      at: AT,
    })
    if (!second.ok) throw new Error(second.error)
    return second.tree
  }

  it('stores trimmed, de-duplicated dependency ids', () => {
    const tree = withTwoCapabilities()
    expect(nodeById(tree, 'c2')?.dependsOn).toEqual(['c1'])
  })

  it('rejects unknown, self and cyclic dependencies', () => {
    const tree = withTwoCapabilities()
    const unknown = addNode(tree, {
      id: 'c3',
      parentId: 'f1',
      kind: 'capability',
      title: '未知',
      tag: 'tag',
      dependsOn: ['nope'],
      at: AT,
    })
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.error).toContain('不存在')

    const self = updateNode(tree, { nodeId: 'c2', dependsOn: ['c2'], at: AT })
    expect(self.ok).toBe(false)
    if (!self.ok) expect(self.error).toContain('自己')

    const back = updateNode(tree, { nodeId: 'c1', dependsOn: ['c2'], at: AT })
    expect(back.ok).toBe(false)
    if (!back.ok) expect(back.error).toContain('成环')
  })

  it('clears dependencies with an empty list and reopens a confirmed node', () => {
    const tree = withTwoCapabilities()
    const started = startNode(tree, { nodeId: 'c1', at: AT })
    if (!started.ok) throw new Error(started.error)
    const awaiting = completeNode(started.tree, { nodeId: 'c1', at: AT })
    if (!awaiting.ok) throw new Error(awaiting.error)
    const confirmed = confirmNodes(awaiting.tree, { nodeIds: ['c1'], at: AT })
    if (!confirmed.ok) throw new Error(confirmed.error)

    const cleared = updateNode(confirmed.tree, { nodeId: 'c2', dependsOn: [], at: AT })
    if (!cleared.ok) throw new Error(cleared.error)
    expect(nodeById(cleared.tree, 'c2')?.dependsOn).toBeUndefined()

    const reopened = updateNode(confirmed.tree, { nodeId: 'c2', dependsOn: ['c1'], at: AT })
    if (!reopened.ok) throw new Error(reopened.error)
    expect(nodeById(reopened.tree, 'c1')?.status).toBe('done')
  })

  it('refuses to delete a subtree another branch depends on', () => {
    const tree = withTwoCapabilities()
    const refused = deleteNode(tree, { nodeId: 'c1', at: AT })
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.error).toContain('c2')

    const { tree: clean } = withNodes()
    const extra = addNode(clean, {
      id: 'c2',
      parentId: 'f1',
      kind: 'capability',
      title: '独立',
      tag: 'tag',
      at: AT,
    })
    if (!extra.ok) throw new Error(extra.error)
    expect(deleteNode(extra.tree, { nodeId: 'c1', at: AT }).ok).toBe(true)
  })

  it('reports dangling dependencies in structural checks', () => {
    const tree = withTwoCapabilities()
    const broken: DesignTree = {
      ...tree,
      nodes: tree.nodes.map((node) => (node.id === 'c2' ? { ...node, dependsOn: ['gone'] } : node)),
    }
    const issues = structuralIssues(broken)
    expect(issues.some((issue) => issue.code === 'missing_dependency')).toBe(true)
  })
})

describe('incremental verification inputs', () => {
  it('fingerprints the feature subtree and ignores fields the verifier cannot read', () => {
    const { tree, featureId, capId } = withNodes()
    const before = featureFingerprint(tree, featureId)
    const touched: DesignTree = {
      ...tree,
      nodes: tree.nodes.map((node) =>
        node.id === capId
          ? { ...node, note: '自检记录', updatedAt: '2026-02-02T00:00:00.000Z' }
          : node,
      ),
    }
    expect(featureFingerprint(touched, featureId)).toBe(before)

    const changed: DesignTree = {
      ...tree,
      nodes: tree.nodes.map((node) =>
        node.id === capId ? { ...node, tag: `${node.tag}；补充验收` } : node,
      ),
    }
    expect(featureFingerprint(changed, featureId)).not.toBe(before)
  })

  it('does not let a sibling feature invalidate the fingerprint', () => {
    const { tree, featureId } = withNodes()
    const added = addNode(tree, {
      id: 'f2',
      parentId: 'm1',
      kind: 'feature',
      title: '退出',
      tag: '清理会话',
      at: AT,
    })
    if (!added.ok) throw new Error(added.error)
    const withSibling = added.tree
    const before = featureFingerprint(withSibling, featureId)
    const edited: DesignTree = {
      ...withSibling,
      nodes: withSibling.nodes.map((node) =>
        node.id === 'f2' ? { ...node, tag: '清理会话与 token' } : node,
      ),
    }
    expect(featureFingerprint(edited, featureId)).toBe(before)
    expect(featureFingerprint(edited, 'f2')).not.toBe(featureFingerprint(withSibling, 'f2'))
  })

  it('requires 概述/机制/验收 once a tag uses headings, and leaves free text alone', () => {
    const { tree, capId } = withNodes()
    expect(structuralIssues(tree).some((issue) => issue.code === 'tag_shape')).toBe(false)

    const partial = updateNode(tree, {
      nodeId: capId,
      tag: '## 概述\n表单校验\n\n## 机制\n- 空值拦截',
      at: AT,
    })
    if (!partial.ok) throw new Error(partial.error)
    expect(
      structuralIssues(partial.tree).find((issue) => issue.code === 'tag_shape')?.message,
    ).toContain('验收')

    const complete = updateNode(partial.tree, {
      nodeId: capId,
      tag: '## 概述\n表单校验\n\n## 机制\n- 空值拦截\n\n## 验收\n单测覆盖三种失败',
      at: AT,
    })
    if (!complete.ok) throw new Error(complete.error)
    expect(structuralIssues(complete.tree).some((issue) => issue.code === 'tag_shape')).toBe(false)
  })
})

describe('atomic leaf tag plans', () => {
  function taggedLeaf(tag: string): DesignTree {
    let tree = empty()
    const nodes = [
      { id: 'm1', parentId: null, kind: 'module' as const, title: 'M', tag: '模块' },
      { id: 'f1', parentId: 'm1', kind: 'feature' as const, title: 'F', tag: '功能' },
      { id: 'c1', parentId: 'f1', kind: 'capability' as const, title: 'C', tag },
    ]
    for (const node of nodes) {
      const added = addNode(tree, { ...node, at: AT })
      if (!added.ok) throw new Error(added.error)
      tree = added.tree
    }
    return tree
  }

  function validTag(extra: { acceptance?: string }): string {
    return [
      '## 概述',
      '交付一件能力。',
      '',
      '## 机制',
      '- 决定：怎么运转。',
      '',
      '## 验收',
      extra.acceptance ?? '单测通过',
    ].join('\n')
  }

  it('reports tag_not_atomic through structuralIssues for a non-atomic leaf', () => {
    const issues = structuralIssues(taggedLeaf(validTag({ acceptance: '- 一\n- 二' }))).filter(
      (issue) => issue.code === 'tag_not_atomic',
    )
    expect(issues).toHaveLength(1)
    expect(issues[0]?.nodeId).toBe('c1')
    expect(issues[0]?.message).toContain('## 验收 有 2 条')
  })

  it('leaves atomic leaves and shape-broken leaves free of tag_not_atomic', () => {
    expect(
      structuralIssues(taggedLeaf(validTag({}))).some((issue) => issue.code === 'tag_not_atomic'),
    ).toBe(false)
    const shapeBroken = taggedLeaf('## 概述\n- 交付一\n- 交付二\n\n## 机制\n- 决定：说明')
    const issues = structuralIssues(shapeBroken)
    expect(issues.some((issue) => issue.code === 'tag_shape' && issue.nodeId === 'c1')).toBe(true)
    expect(issues.some((issue) => issue.code === 'tag_not_atomic')).toBe(false)
  })
})

describe('upstream change cascade', () => {
  function cascadeTree(): DesignTree {
    let tree = empty()
    const add = (input: Parameters<typeof addNode>[1]): void => {
      const result = addNode(tree, input)
      if (!result.ok) throw new Error(result.error)
      tree = result.tree
    }
    add({ id: 'm', parentId: null, kind: 'module', title: '模块', tag: 'tag', at: AT })
    add({ id: 'f', parentId: 'm', kind: 'feature', title: '功能', tag: 'tag', at: AT })
    add({ id: 'a', parentId: 'f', kind: 'capability', title: '上游', tag: 'tag', at: AT })
    add({
      id: 'b',
      parentId: 'f',
      kind: 'capability',
      title: '直接下游',
      tag: 'tag',
      dependsOn: ['a'],
      at: AT,
    })
    add({
      id: 'c',
      parentId: 'f',
      kind: 'capability',
      title: '传递下游',
      tag: 'tag',
      dependsOn: ['b'],
      at: AT,
    })
    add({ id: 'd', parentId: 'f', kind: 'capability', title: '无关分支', tag: 'tag', at: AT })
    add({
      id: 'e',
      parentId: 'f',
      kind: 'capability',
      title: '跳过分支',
      tag: 'tag',
      dependsOn: ['a'],
      at: AT,
    })
    const statuses: Record<string, DesignTree['nodes'][number]['status']> = {
      f: 'done',
      a: 'done',
      b: 'done',
      c: 'awaiting_confirmation',
      d: 'done',
      e: 'skipped',
    }
    return {
      ...tree,
      nodes: tree.nodes.map((node) =>
        statuses[node.id]
          ? {
              ...node,
              status: statuses[node.id]!,
              ...(node.status === 'done' ? { confirmedAt: AT } : {}),
            }
          : node,
      ),
    }
  }

  it('resets direct and transitive done/awaiting dependents on plan edit, in one revision', () => {
    const tree = cascadeTree()
    const before = tree.revision
    const result = updateNode(tree, { nodeId: 'a', tag: '新计划', at: AT })
    if (!result.ok) throw new Error(result.error)
    expect(result.tree.revision).toBe(before + 1)
    expect(result.cascaded?.map((row) => row.id).sort()).toEqual(['b', 'c'])
    expect(nodeById(result.tree, 'a')?.status).toBe('pending')
    expect(nodeById(result.tree, 'b')?.status).toBe('pending')
    expect(nodeById(result.tree, 'b')?.confirmedAt).toBeUndefined()
    expect(nodeById(result.tree, 'b')?.note).toContain('上游「上游」变更')
    expect(nodeById(result.tree, 'c')?.status).toBe('pending')
    expect(nodeById(result.tree, 'c')?.note).toContain('上游「上游」变更')
    expect(nodeById(result.tree, 'd')?.status).toBe('done')
    expect(nodeById(result.tree, 'e')?.status).toBe('skipped')
    expect(nodeById(result.tree, 'f')?.status).toBe('done')
  })

  it('does not cascade when the edit leaves a pending node pending', () => {
    const base = cascadeTree()
    const tree: DesignTree = {
      ...base,
      nodes: base.nodes.map((node) =>
        node.id === 'a' ? { ...node, status: 'pending' as const } : node,
      ),
    }
    const result = updateNode(tree, { nodeId: 'a', tag: '新计划', at: AT })
    if (!result.ok) throw new Error(result.error)
    expect(result.cascaded).toBeUndefined()
    expect(nodeById(result.tree, 'b')?.status).toBe('done')
  })

  it('resets dependents when the user rejects a node', () => {
    const base = cascadeTree()
    const tree: DesignTree = {
      ...base,
      nodes: base.nodes.map((node) =>
        node.id === 'a' ? { ...node, status: 'awaiting_confirmation' as const } : node,
      ),
    }
    const result = rejectNode(tree, { nodeId: 'a', note: '再改改', at: AT })
    if (!result.ok) throw new Error(result.error)
    expect(result.cascaded?.map((row) => row.id).sort()).toEqual(['b', 'c'])
    expect(nodeById(result.tree, 'a')?.status).toBe('in_progress')
    expect(nodeById(result.tree, 'b')?.status).toBe('pending')
    expect(nodeById(result.tree, 'c')?.status).toBe('pending')
    expect(nodeById(result.tree, 'd')?.status).toBe('done')
    expect(nodeById(result.tree, 'e')?.status).toBe('skipped')
  })
})
