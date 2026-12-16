/**
 * 完整性验证编排：结构预检、增量选脏 feature、启动工作流、写 running、
 * 等结果、合并后写 passed/failed。全部在 service 的每会话串行锁里执行。
 */
import type { DesignTree } from '@waw/shared-types'
import { sessionKey } from '../session-file.js'
import { collectCodeDigests } from './code-digest.js'
import { writeDesignTree } from './store.js'
import { structuralIssues } from './tree.js'
import {
  carriedFeatures,
  dirtyFeatures,
  mergeOutcomeFeatures,
  stampCodeDigests,
} from './verification-plan.js'
import { now, type DesignServiceContext } from './service-shared.js'
import type { DesignService, DesignServiceResult, DesignVerifierOutcome } from './service.js'

export function createVerify(ctx: DesignServiceContext): DesignService['verify'] {
  const {
    workspaceRoot,
    resolveRoot,
    onChange,
    verifier,
    activeVerifications,
    serialized,
    lockedRead,
  } = ctx

  return function verify(sessionId, options) {
    type Prepared =
      | { ok: false; result: DesignServiceResult }
      | {
          ok: true
          kind: 'running'
          revision: number
          runId: string
          scope: string[]
          codeDigests: Record<string, string>
          treeDigest?: string
          running: Promise<DesignVerifierOutcome>
        }
      | { ok: true; kind: 'passed'; result: DesignServiceResult }

    return serialized(sessionId, async (): Promise<Prepared> => {
      const tree = await lockedRead(sessionId)
      if (!tree || tree.status === 'cleared') {
        return { ok: false, result: { ok: false, error: '本会话还没有执行树' } }
      }
      if (tree.status !== 'active') {
        return {
          ok: false,
          result: { ok: false, error: '执行树已结束；先 close status="active"' },
        }
      }
      if (tree.execution?.status === 'running') {
        return {
          ok: false,
          result: { ok: false, error: '并行实现正在运行；停止或等它结束后再 verify' },
        }
      }
      // Scope by run id, not revision: `read` has already turned dead runs
      // into `failed`, so `running` here means this process is waiting on it.
      if (tree.verification?.status === 'running') {
        return {
          ok: false,
          result: {
            ok: false,
            error: `验证工作流已在运行（run ${tree.verification.runId ?? '?'}）`,
          },
        }
      }

      const features = tree.nodes.filter((node) => node.kind === 'feature')
      if (features.length === 0) {
        return {
          ok: false,
          result: { ok: false, error: '执行树里没有 feature 节点，无从验证' },
        }
      }
      const carried = carriedFeatures(tree)

      // Structural problems are free to find and would waste one model call
      // per feature. Refuse before starting the workflow.
      const issues = structuralIssues(tree)
      if (issues.length > 0) {
        const at = now()
        const failed: DesignTree = {
          ...tree,
          verification: {
            status: 'failed',
            at,
            endedAt: at,
            revision: tree.revision,
            checked: 0,
            issues,
            // Keep the per-feature records: after the structure is fixed, an
            // unchanged feature does not need a second model call.
            ...(Object.keys(carried).length > 0 ? { features: carried } : {}),
          },
        }
        await writeDesignTree(workspaceRoot, failed)
        onChange?.(failed, sessionId)
        return {
          ok: false,
          result: {
            ok: false,
            error: `结构检查未通过（${issues.length} 项），验证工作流未启动`,
            issues,
            tree: failed,
          },
        }
      }

      // Incremental: re-check only features whose subtree changed, whose
      // declared landing-point code changed, or that failed last time. `full`
      // is the escape hatch for code changes that never touched the tree.
      const { perFeature: codeDigests, treeDigest } = await collectCodeDigests(
        resolveRoot(sessionId),
        tree,
      )
      const dirty = dirtyFeatures(tree, features, carried, { ...options, codeDigests })

      if (dirty.length === 0) {
        const at = now()
        const passed: DesignTree = {
          ...tree,
          verification: {
            status: 'passed',
            at,
            endedAt: at,
            revision: tree.revision,
            ...(treeDigest !== undefined ? { codeDigest: treeDigest } : {}),
            checked: features.length,
            issues: [],
            features: stampCodeDigests(carried, features, codeDigests),
            scope: [],
          },
        }
        await writeDesignTree(workspaceRoot, passed)
        onChange?.(passed, sessionId)
        return { ok: true, kind: 'passed', result: { ok: true, tree: passed } }
      }

      if (!verifier) {
        return {
          ok: false,
          result: {
            ok: false,
            error: 'workflow 模块未开启，无法启动完整性验证；在 /modules 打开 workflow 后重试',
          },
        }
      }

      const start = await verifier.start(tree, sessionKey(sessionId), {
        features: dirty,
        carried,
      })
      if (!start.ok) return { ok: false, result: { ok: false, error: start.error } }

      const running: DesignTree = {
        ...tree,
        verification: {
          status: 'running',
          at: now(),
          revision: tree.revision,
          runId: start.runId,
          checked: 0,
          issues: [],
          // Written up front so a process restart keeps the last verdicts for
          // the features this run is not re-checking.
          features: carried,
          scope: dirty.map((feature) => feature.id),
        },
      }
      // Register before writing: a concurrent `read` (panel GET, turn start)
      // that sees `running` must not mistake this live run for an orphan and
      // hand the tree back as `failed` — the lock depends on it.
      activeVerifications.add(start.runId)
      try {
        await writeDesignTree(workspaceRoot, running)
      } catch (err) {
        activeVerifications.delete(start.runId)
        throw err
      }
      onChange?.(running, sessionId)
      return {
        ok: true,
        kind: 'running',
        revision: tree.revision,
        runId: start.runId,
        scope: dirty.map((feature) => feature.id),
        codeDigests,
        ...(treeDigest !== undefined ? { treeDigest } : {}),
        running: start.result,
      }
    }).then(async (prepared): Promise<DesignServiceResult> => {
      if (!prepared.ok) return prepared.result
      if (prepared.kind === 'passed') return prepared.result
      let outcome: DesignVerifierOutcome
      try {
        outcome = await prepared.running
      } catch (err) {
        outcome = {
          ok: false,
          checked: 0,
          issues: [],
          error: err instanceof Error ? err.message : String(err),
        }
      }
      try {
        return await serialized(sessionId, async (): Promise<DesignServiceResult> => {
          // Cancelled while the workflow was winding down: discard the late
          // result rather than overwriting the cancelled verdict.
          if (!activeVerifications.has(prepared.runId)) {
            return { ok: false, error: '完整性验证已被取消，没有结论；需要重新 verify' }
          }
          const tree = await lockedRead(sessionId)
          if (!tree) return { ok: false, error: '执行树在验证期间被删除' }
          const current = tree.nodes.filter((node) => node.kind === 'feature')
          const merged = stampCodeDigests(
            mergeOutcomeFeatures(tree, current, outcome, carriedFeatures(tree), now()),
            current,
            prepared.codeDigests,
          )
          const perFeature = current.flatMap((feature) => merged[feature.id]?.issues ?? [])
          const issues = perFeature.length > 0 ? perFeature : outcome.issues
          const passed =
            outcome.ok &&
            issues.length === 0 &&
            current.length > 0 &&
            current.every((feature) => merged[feature.id]?.ok === true)
          const finishedAt = now()
          const finished: DesignTree = {
            ...tree,
            verification: {
              status: passed ? 'passed' : 'failed',
              at: finishedAt,
              endedAt: finishedAt,
              revision: prepared.revision,
              ...(tree.verification?.runId ? { runId: tree.verification.runId } : {}),
              ...(prepared.treeDigest !== undefined ? { codeDigest: prepared.treeDigest } : {}),
              checked: passed ? current.length : outcome.checked,
              issues,
              features: merged,
              scope: prepared.scope,
            },
          }
          await writeDesignTree(workspaceRoot, finished)
          onChange?.(finished, sessionId)
          return {
            ok: passed,
            tree: finished,
            ...(passed
              ? {}
              : {
                  error:
                    outcome.error ??
                    `完整性验证未通过（${issues.length} 项）；按 issues 补实现或补描述后重新 verify`,
                }),
            ...(issues.length > 0 ? { issues } : {}),
          }
        })
      } finally {
        activeVerifications.delete(prepared.runId)
      }
    })
  }
}

export function createCancelVerification(
  ctx: DesignServiceContext,
): DesignService['cancelVerification'] {
  const { workspaceRoot, onChange, verifier, activeVerifications, serialized, lockedRead } = ctx

  return function cancelVerification(sessionId) {
    return serialized(sessionId, async (): Promise<DesignServiceResult> => {
      const tree = await lockedRead(sessionId)
      const verification = tree?.verification
      const runId = verification?.runId
      if (
        !tree ||
        tree.status === 'cleared' ||
        verification?.status !== 'running' ||
        !runId ||
        !activeVerifications.has(runId)
      ) {
        return { ok: false, error: '当前没有运行中的完整性验证' }
      }
      try {
        await verifier?.cancel?.(runId)
      } catch {
        // The run registry may already be gone; the cancelled verdict still wins.
      }
      activeVerifications.delete(runId)
      const cancelled: DesignTree = {
        ...tree,
        verification: {
          ...verification,
          status: 'failed',
          endedAt: now(),
          issues: [
            {
              nodeId: '',
              code: 'interrupted',
              message: '完整性验证已被取消，没有结论；需要重新 verify',
            },
          ],
        },
      }
      await writeDesignTree(workspaceRoot, cancelled)
      onChange?.(cancelled, sessionId)
      return { ok: true, tree: cancelled }
    })
  }
}
