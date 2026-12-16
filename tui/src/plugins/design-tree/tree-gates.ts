/**
 * 执行树的结构检查与收尾门禁：`structuralIssues`（免费预检，先于模型调用）
 * 与 `closeGate`（`close status="done"` 的唯一判据）。
 */
import type { DesignIssue, DesignNode, DesignTree } from '@waw/shared-types'
import { isExecutableLeaf } from './leaf.js'
import { tagAtomicityIssue, tagShapeIssue } from './tag-rules.js'
import { findDependencyCycle, nodeById, subtreeOf } from './tree-graph.js'

/** Cheap, deterministic checks — run before spending any model calls. */
export function structuralIssues(tree: DesignTree): DesignIssue[] {
  const issues: DesignIssue[] = []
  if (tree.execution?.test?.status === 'failed') {
    issues.push({
      nodeId: '',
      code: 'integration_test_failed',
      message: '最近一次并行实现的集成测试未通过，请修复并重跑测试后再 verify',
    })
  }
  const ids = new Set(tree.nodes.map((node) => node.id))
  for (const node of tree.nodes) {
    for (const dep of node.dependsOn ?? []) {
      if (dep === node.id) {
        issues.push({
          nodeId: node.id,
          code: 'missing_dependency',
          message: `「${node.title}」依赖自己`,
        })
      } else if (!ids.has(dep)) {
        issues.push({
          nodeId: node.id,
          code: 'missing_dependency',
          message: `「${node.title}」依赖的节点已不存在：${dep}`,
        })
      }
    }
  }
  const cycle = findDependencyCycle(tree.nodes)
  if (cycle) {
    const first = cycle[0]
    issues.push({
      nodeId: first,
      code: 'dependency_cycle',
      message: `依赖成环：${cycle.map((id) => nodeById(tree, id)?.title ?? id).join(' → ')}`,
    })
  }
  for (const node of tree.nodes) {
    if (!node.tag.trim()) {
      issues.push({
        nodeId: node.id,
        code: 'empty_tag',
        message: `「${node.title}」没有 tag（详细计划）`,
      })
    } else {
      const shape = tagShapeIssue(node)
      if (shape) {
        issues.push(shape)
      } else {
        const atomic = tagAtomicityIssue(node, isExecutableLeaf(tree, node))
        if (atomic) issues.push(atomic)
      }
    }
    if (node.status === 'blocked') {
      issues.push({
        nodeId: node.id,
        code: 'unfinished',
        message: `「${node.title}」仍受阻${node.note ? `：${node.note}` : ''}`,
      })
    } else if (node.status !== 'done' && node.status !== 'skipped') {
      issues.push({
        nodeId: node.id,
        code: 'unfinished',
        message: `「${node.title}」尚未完成并确认（${node.status}）`,
      })
    }
    if (node.kind === 'feature') {
      const descendants = subtreeOf(tree, node.id).filter((row) => row.id !== node.id)
      if (!descendants.some((row) => row.kind === 'capability' || row.kind === 'description')) {
        issues.push({
          nodeId: node.id,
          code: 'missing_children',
          message: `功能「${node.title}」下面没有 capability/description 节点`,
        })
      }
    }
  }
  // Duplicate titles are only confusing among siblings; the same name under two
  // modules is a legitimate coincidence.
  const byParent = new Map<string, DesignNode[]>()
  for (const node of tree.nodes) {
    const key = node.parentId ?? ''
    const list = byParent.get(key) ?? []
    list.push(node)
    byParent.set(key, list)
  }
  for (const siblings of byParent.values()) {
    const seen = new Map<string, DesignNode>()
    for (const node of siblings) {
      const key = node.title.trim().toLowerCase()
      const first = seen.get(key)
      if (first) {
        issues.push({
          nodeId: node.id,
          code: 'duplicate_title',
          message: `同级标题重复：「${node.title}」（与 ${first.id} 同名）`,
        })
      } else {
        seen.set(key, node)
      }
    }
  }
  return issues
}

/**
 * Why `close status="done"` must be refused, or null.
 *
 * A passing verification only counts for the exact tree it checked: any content
 * or status change bumps `revision` and the result is stale. The workspace code
 * behind the tree's landing points is covered too: if the digest differs from
 * the one recorded by verify, the pass is stale as well. Old trees without a
 * recorded digest stay closable.
 */
export function closeGate(
  tree: DesignTree,
  opts: { currentCodeDigest?: string } = {},
): string | null {
  if (tree.nodes.length === 0) return '执行树还没有节点'
  if (tree.execution?.test?.status === 'failed') {
    return '最近一次并行实现的集成测试未通过，请修复并重跑测试后再 close'
  }
  const unfinished = tree.nodes.filter(
    (node) => node.status !== 'done' && node.status !== 'skipped',
  )
  if (unfinished.length > 0) {
    return `还有 ${unfinished.length} 个节点未确认完成（如「${unfinished[0]?.title ?? ''}」）；逐个完成并 confirm_node 确认`
  }
  const verification = tree.verification
  if (!verification) return '还没有做完整性验证（cmd::design::verify）'
  if (verification.status !== 'passed') {
    return `上次完整性验证未通过（${verification.status}）；修完 issues 后重新 verify`
  }
  if (verification.revision !== tree.revision) {
    return `完整性验证针对的是 revision ${verification.revision}，树已变到 ${tree.revision}；必须重新 verify`
  }
  if (verification.codeDigest !== undefined && verification.codeDigest !== opts.currentCodeDigest) {
    return '验证后工作区落点代码已变更，请重新 cmd::design::verify'
  }
  return null
}
