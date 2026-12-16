/**
 * 增量验证的「选谁跑」与「结论合并」。
 *
 * 验证的输入是树 + 上次结论：一个 feature 只有在子树指纹变了、上次没通过、
 * 或明确要求全量时才需要重跑；其余功能沿用上次的 `DesignVerifiedFeature`。
 * 这里只放纯计算，不碰工作流、磁盘与会话锁——那些在 service.ts。
 */
import type {
  DesignIssue,
  DesignNode,
  DesignTree,
  DesignVerification,
  DesignVerifiedFeature,
} from '@waw/shared-types'
import { featureFingerprint } from './tree.js'

/** The part of a verifier outcome this module reconciles. */
export type VerifierOutcomeShape = {
  ok: boolean
  issues: DesignIssue[]
  features?: Record<string, DesignVerifiedFeature>
}

/** Feature records from the last verification, keyed by node id (current tree only). */
export function carriedFeatures(tree: DesignTree): Record<string, DesignVerifiedFeature> {
  const records: Record<string, DesignVerifiedFeature> = {}
  for (const node of tree.nodes) {
    if (node.kind !== 'feature') continue
    const record = tree.verification?.features?.[node.id]
    if (record) records[node.id] = record
  }
  return records
}

/**
 * The features this verify actually has to check.
 *
 * `full` is the escape hatch for code changes that never touched the tree; the
 * default carries every feature whose subtree still matches a passing record.
 */
export function dirtyFeatures(
  tree: DesignTree,
  features: DesignNode[],
  carried: Record<string, DesignVerifiedFeature>,
  options: { full?: boolean; codeDigests?: Record<string, string> } = {},
): DesignNode[] {
  if (options.full) return features
  return features.filter((feature) => {
    const record = carried[feature.id]
    if (!record || !record.ok || record.fingerprint !== featureFingerprint(tree, feature.id)) {
      return true
    }
    if (options.codeDigests) {
      // Working-tree code behind the feature's declared landing points changed
      // since the last verdict (or an old record never recorded a digest).
      if (record.codeDigest !== options.codeDigests[feature.id]) return true
    }
    return false
  })
}

/**
 * Stamp each current feature record with its current code digest (or clear a
 * stale one when the feature declares no landing points).
 */
export function stampCodeDigests(
  records: Record<string, DesignVerifiedFeature>,
  features: DesignNode[],
  codeDigests: Record<string, string>,
): Record<string, DesignVerifiedFeature> {
  const out: Record<string, DesignVerifiedFeature> = {}
  for (const feature of features) {
    const record = records[feature.id]
    if (!record) continue
    const digest = codeDigests[feature.id]
    const next: DesignVerifiedFeature = { ...record }
    if (digest !== undefined) next.codeDigest = digest
    else delete next.codeDigest
    out[feature.id] = next
  }
  return out
}

/** True when `nodeId` is `rootId` or one of its descendants. */
function inSubtree(tree: DesignTree, rootId: string, nodeId: string): boolean {
  let current: DesignNode | undefined = tree.nodes.find((node) => node.id === nodeId)
  while (current) {
    if (current.id === rootId) return true
    const parentId = current.parentId
    current = parentId ? tree.nodes.find((node) => node.id === parentId) : undefined
  }
  return false
}

/**
 * Reconcile a verifier outcome with the tree's current features.
 *
 * The workflow verifier returns one record per feature, carried ones included.
 * A custom verifier may only return a flat verdict; such a feature keeps its
 * previous record when that record passed, and otherwise inherits the issues
 * that name it or its descendants.
 */
export function mergeOutcomeFeatures(
  tree: DesignTree,
  features: DesignNode[],
  outcome: VerifierOutcomeShape,
  carried: Record<string, DesignVerifiedFeature>,
  at: string,
): Record<string, DesignVerifiedFeature> {
  const records: Record<string, DesignVerifiedFeature> = {}
  for (const feature of features) {
    const own = outcome.features?.[feature.id]
    if (own) {
      records[feature.id] = own
      continue
    }
    const previous = carried[feature.id]
    if (previous?.ok) {
      records[feature.id] = previous
      continue
    }
    const scoped = outcome.issues.filter(
      (issue) => !issue.nodeId || inSubtree(tree, feature.id, issue.nodeId),
    )
    const ok = outcome.ok && scoped.length === 0
    records[feature.id] = {
      fingerprint: featureFingerprint(tree, feature.id),
      ok,
      checkedAt: at,
      ...(ok ? {} : { issues: scoped }),
    }
  }
  return records
}

/**
 * The verification record without the per-feature fingerprints: those exist for
 * the incremental planner, not for the model, and a 200-feature tree would
 * otherwise ride along in every design tool result.
 */
export function verificationForModel(
  verification?: DesignVerification | null,
): Record<string, unknown> | null {
  if (!verification) return null
  return {
    status: verification.status,
    at: verification.at,
    revision: verification.revision,
    ...(verification.runId ? { runId: verification.runId } : {}),
    checked: verification.checked,
    issues: verification.issues,
    ...(verification.scope ? { scope: verification.scope } : {}),
  }
}
