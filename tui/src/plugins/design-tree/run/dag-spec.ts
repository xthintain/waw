/**
 * Turn the design plan into the generic AgentDag spec and template fills.
 *
 * This is the only design-specific prompt assembly left. AgentDag never learns
 * what a capability node is; it receives units whose prompts already contain
 * the node's tag, its ancestors and its satisfied dependencies.
 */
import type {
  DesignExecutionEntry,
  DesignNode,
  DesignTree,
  TuiAgentDagSpec,
} from '@waw/shared-types'
import {
  IMPLEMENT_SYSTEM,
  INTEGRATE_SYSTEM,
  implementPrompt,
  integrationRules,
  type ImplementationDependency,
} from './prompt.js'

const MAX_CONCURRENT_LIMIT = 6
const DEFAULT_MAX_CONCURRENT = 3

export function normalizeMaxConcurrent(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_MAX_CONCURRENT
  return Math.min(MAX_CONCURRENT_LIMIT, Math.max(1, Math.trunc(value)))
}

export interface DesignDagBuildInput {
  tree: DesignTree
  entries: readonly DesignExecutionEntry[]
  /** Dependency ids satisfied before this run (done/skipped/awaiting). */
  satisfied: readonly string[]
  maxConcurrent: number
  testCommand?: string
}

export interface DesignDagBuild {
  spec: TuiAgentDagSpec
  label: string
  fills: Record<string, unknown>
}

export function buildDesignDag(input: DesignDagBuildInput): DesignDagBuild {
  const { tree, entries } = input
  const byId = new Map(tree.nodes.map((node) => [node.id, node]))
  const satisfied = new Set(input.satisfied)
  const unitIds = new Set(entries.map((entry) => entry.nodeId))

  const units = entries.map((entry) => {
    const node = byId.get(entry.nodeId)
    if (!node) {
      throw new Error(`设计节点不存在：${entry.nodeId}`)
    }
    const dependencies: ImplementationDependency[] = entry.dependsOn
      .map((depId) => byId.get(depId))
      .filter((dep): dep is DesignNode => dep !== undefined)
      .map((dep) => ({
        node: dep,
        // A dependency not owned by this run was already implemented or is
        // awaiting the user's confirmation; the prompt says so. This-run
        // dependencies have no note yet, and the child can read their files.
        state: satisfied.has(dep.id) || !unitIds.has(dep.id) ? 'prior' : 'this-run',
      }))
    return {
      id: node.id,
      title: node.title,
      prompt: implementPrompt({
        tree,
        node,
        ancestors: ancestorPath(byId, node),
        dependencies,
      }),
      // Only unit→unit edges belong in the spec; satisfied dependencies are
      // context in the prompt, not scheduling constraints.
      dependsOn: entry.dependsOn.filter((depId) => unitIds.has(depId)),
      maxAttempts: 2,
      requireVerdict: true,
    }
  })

  const spec: TuiAgentDagSpec = {
    version: 1,
    context: [
      `项目：${tree.title}`,
      ...(tree.objective ? [`目标：${tree.objective}`] : []),
      '工作区就是本会话绑定的项目；只实现本次列出的单元，不要越过节点 tag 的落点。',
    ].join('\n'),
    maxConcurrent: normalizeMaxConcurrent(input.maxConcurrent),
    ...(units.length === 0 ? { allowEmpty: true } : {}),
    units,
  }

  return {
    spec,
    label: `并行实现 · ${tree.title}`,
    fills: {
      '1.value': spec,
      '2.text': IMPLEMENT_SYSTEM,
      '3.text': integrationRules({
        tree,
        ...(input.testCommand ? { testCommand: input.testCommand } : {}),
      }),
      '4.text': INTEGRATE_SYSTEM,
    },
  }
}

function ancestorPath(byId: ReadonlyMap<string, DesignNode>, node: DesignNode): DesignNode[] {
  const path: DesignNode[] = []
  const seen = new Set<string>()
  let current: DesignNode | undefined = node
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    path.unshift(current)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return path
}
