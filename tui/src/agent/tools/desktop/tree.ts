/**
 * `cmd::tree::*` — the engineering-tree tool pack.
 *
 * Registered only in a host that owns a bdy-core child, and advertised only for
 * a conversation whose project carries `.bdynd` (the composition asks
 * `TreePort.isNodeTree` per run). The model gets these names exactly where the
 * timeline exists, instead of discovering a pack it cannot use.
 *
 * The pack is deliberately read-mostly: `add_node` and `increment` extend a
 * line, `merge` combines two lines, and `checkout_node` moves the working tree.
 * None of them rewrites an existing node; a node is an immutable version.
 */
import type { ToolRegistry } from '../../tool-registry.js'
import type {
  DesktopToolPorts,
  TreePort,
  TreePortDiff,
  TreePortMergePlan,
  TreePortNode,
} from '../../desktop-ports/types.js'
import type { ToolContext } from '../../types.js'
import { toolConfirmRequiredResult } from '../../approval.js'
import { jsonResult, textResult } from '../_result.js'

const NAME = {
  status: 'cmd::tree::status',
  list: 'cmd::tree::list',
  search: 'cmd::tree::search',
  review: 'cmd::tree::review',
  compare: 'cmd::tree::compare',
  add: 'cmd::tree::add_node',
  increment: 'cmd::tree::increment',
  checkout: 'cmd::tree::checkout_node',
  merge: 'cmd::tree::merge',
} as const

export const TREE_TOOL_NAMES = Object.values(NAME)

/** Shown in the HITL dialog before the working tree is rewritten. */
export const TREE_CHECKOUT_CONFIRM_PROMPT =
  'Switch the engineering tree to this node? Every tracked file in the workspace ' +
  'is rewritten to that snapshot and HEAD moves there; uncommitted edits that ' +
  'are not in the snapshot are lost. Another conversation running in this ' +
  'project must be stopped first.'

type TreeDef = {
  name: string
  description: string
  usage: string
  properties: Record<string, unknown>
  required?: string[]
}

const TREE_TOOLS: readonly TreeDef[] = [
  {
    name: NAME.status,
    description: '工程树状态：HEAD 节点、当前分支、节点/分支计数。先看它再决定看哪个节点。',
    usage: '工程树总览（HEAD、分支、节点数）。不确定时间线现状时先调它。',
    properties: {},
  },
  {
    name: NAME.list,
    description: '列出工程树节点（默认只列本地快照，按时间正序）。含分叉与合并的第二父节点。',
    usage: '浏览节点历史；branch 过滤一个分支，includeGit 才列 Git 提交指针。',
    properties: {
      branch: { type: 'string', description: '只列这个分支' },
      limit: { type: 'number', description: '最多返回多少个（默认 50，最近的优先；0 表示全部）' },
      includeGit: { type: 'boolean', description: '是否包含只有 Git 位置的导入节点，默认 false' },
    },
  },
  {
    name: NAME.search,
    description: '在工程树节点里搜索：消息、分支名、#序号、节点 id 短哈希。',
    usage: '想起「那段改动叫什么」时搜索节点，拿到 nodeId 再做 review/compare/checkout。',
    properties: {
      query: { type: 'string', description: '关键字、#12 这样的序号，或节点 id 前缀' },
      limit: { type: 'number', description: '最多返回 10 条' },
    },
    required: ['query'],
  },
  {
    name: NAME.review,
    description: '回顾一个节点相对其父节点的文件改动（新增/修改/删除与行数）。',
    usage: '「这个节点改了什么」；默认看 HEAD。detailed=true 时附文件清单。',
    properties: {
      nodeId: { type: 'string', description: '要回顾的节点，缺省为 HEAD' },
      parentId: { type: 'string', description: '对比的父节点；缺省用该节点的 parentId' },
      detailed: { type: 'boolean', description: '是否附上完整文件清单' },
    },
  },
  {
    name: NAME.compare,
    description: '对比两个任意节点的文件差异（跨分支）。合并前先看差异用 merge 的 plan 模式。',
    usage: '任意两节点的文件差异与行数统计；from 是旧的一侧。',
    properties: {
      from: { type: 'string', description: '对比起点节点 id' },
      to: { type: 'string', description: '对比终点节点 id' },
    },
    required: ['from', 'to'],
  },
  {
    name: NAME.add,
    description: '把当前工作区存成一个新的工程树节点（快照文件 + 这段对话）。',
    usage: '完成一段改动后固化版本；parentId 留空继续当前 HEAD，指定旧节点则分叉。',
    properties: {
      message: { type: 'string', description: '节点说明（≤200 字）' },
      parentId: { type: 'string', description: '父节点；缺省为当前 HEAD' },
    },
    required: ['message'],
  },
  {
    name: NAME.increment,
    description: '节点增量：把锚点节点之后的真实 Git 提交导入工程树，新提交成为锚点的子节点。',
    usage: '项目在自己的 Git 里继续提交后，把新 commit 补进工程树；锚点必须有 Git 锚点。',
    properties: {
      nodeId: { type: 'string', description: '锚点节点，缺省为 HEAD' },
      ref: { type: 'string', description: '导入哪个 Git ref，缺省当前分支' },
    },
  },
  {
    name: NAME.checkout,
    description: '切换工程树节点：把该节点的文件恢复到工作区，并把 HEAD 移过去。',
    usage: '回到某个版本继续工作；会重写工作区文件，旧节点上继续快照会自动分叉。',
    properties: {
      nodeId: { type: 'string', description: '要切换到的节点 id' },
    },
    required: ['nodeId'],
  },
  {
    name: NAME.merge,
    description:
      '合并两个节点（三方合并，共同祖先为 base）。mode=plan 只预览；mode=apply 写入并生成合并节点。冲突默认不写入，可改用 conflictPolicy=markers 写冲突标记。',
    usage: '把另一条线的改动合进当前 HEAD；先 plan 看冲突，再 apply。',
    properties: {
      theirs: { type: 'string', description: '要合入的节点 id' },
      ours: { type: 'string', description: '合并目标，缺省为 HEAD' },
      mode: { type: 'string', enum: ['plan', 'apply'], description: '默认 plan' },
      conflictPolicy: {
        type: 'string',
        enum: ['abort', 'markers'],
        description: '冲突时 abort=不写入（默认），markers=写入冲突标记且不生成节点',
      },
      message: { type: 'string', description: '合并节点说明' },
    },
    required: ['theirs'],
  },
]

function nodeLabel(node: TreePortNode): string {
  const message = node.message.trim() || '（无说明）'
  return `#${node.seq} ${message} [${node.branch}] ${node.id}`
}

function headOrThrow(status: { head: string }): string {
  if (!status.head) throw new Error('工程树还没有 HEAD；先 add_node 建一个节点')
  return status.head
}

function scoreNode(node: TreePortNode, query: string): number {
  const q = query.trim().toLowerCase()
  if (!q) return 0
  const message = node.message.toLowerCase()
  const branch = node.branch.toLowerCase()
  const id = node.id.toLowerCase()
  let score = 0
  if (q === `#${node.seq}` || q === String(node.seq)) score = Math.max(score, 120)
  if (message === q) score = Math.max(score, 110)
  if (message.startsWith(q)) score = Math.max(score, 90)
  if (message.includes(q)) score = Math.max(score, 70)
  if (branch.includes(q)) score = Math.max(score, 50)
  if (id.includes(q)) score = Math.max(score, 40)
  return score
}

function diffSummary(diff: TreePortDiff): Record<string, unknown> {
  return {
    from: diff.from,
    to: diff.to,
    files: diff.files,
    additions: diff.additions,
    deletions: diff.deletions,
    added: diff.added,
    modified: diff.modified,
    deleted: diff.deleted,
  }
}

function planSummary(plan: TreePortMergePlan): Record<string, unknown> {
  return {
    ours: plan.ours,
    theirs: plan.theirs,
    baseId: plan.baseId,
    relation: plan.relation,
    files: plan.files,
    conflicts: plan.conflicts,
    additions: plan.additions,
    deletions: plan.deletions,
  }
}

export function registerDesktopTreeTools(
  registry: ToolRegistry,
  ports: DesktopToolPorts,
  tree: TreePort,
): void {
  const emitTree = (
    ctx: ToolContext,
    event: {
      root: string
      nodeId?: string
      reason: 'snapshot' | 'checkout' | 'merge' | 'increment'
    },
  ) =>
    ports.emit?.({
      type: 'tree_changed',
      ...event,
      ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
    })

  const ensureTree = (ctx: ToolContext): void => {
    if (!tree.available()) {
      throw new Error(tree.unavailableReason() || '当前机器上没有可用的 bdy-core')
    }
    if (!tree.isNodeTree(ctx.workspaceRoot)) {
      throw new Error('当前项目不是工程树（缺少 .bdynd）；先在桌面里把项目转为工程树')
    }
  }

  const sessionId = (ctx: ToolContext): string => {
    if (!ctx.sessionId) throw new Error('当前调用没有会话 id，无法把节点绑定到对话')
    return ctx.sessionId
  }

  for (const def of TREE_TOOLS) {
    registry.upsert(
      {
        name: def.name,
        description: def.description,
        inputSchema: {
          type: 'object',
          properties: def.properties,
          ...(def.required ? { required: def.required } : {}),
        },
        usage: def.usage,
        source: 'builtin',
        scope: 'workspace',
        category: 'tree',
      },
      async (args, ctx) => {
        try {
          ensureTree(ctx)
          const root = ctx.workspaceRoot
          switch (def.name) {
            case NAME.status: {
              const status = await tree.status(root)
              return jsonResult(status)
            }
            case NAME.list: {
              const branch = String(args.branch ?? '').trim()
              const includeGit = args.includeGit === true
              const rawLimit = Number(args.limit)
              const limit = Number.isFinite(rawLimit) && rawLimit >= 0 ? Math.floor(rawLimit) : 50
              const [status, all] = await Promise.all([tree.status(root), tree.list(root)])
              let nodes = all
              if (branch) nodes = nodes.filter((node) => node.branch === branch)
              if (!includeGit) nodes = nodes.filter((node) => node.kind === 'native')
              const sorted = [...nodes].sort((a, b) => a.timeMs - b.timeMs)
              const shown = limit === 0 ? sorted : sorted.slice(-limit)
              return jsonResult({
                head: status.head,
                branches: status.branches,
                nodes: shown.map((node) => ({
                  ...node,
                  head: node.id === status.head,
                })),
              })
            }
            case NAME.search: {
              const query = String(args.query ?? '').trim()
              if (!query) return textResult('query is required', true)
              const rawLimit = Number(args.limit)
              const limit =
                Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, Math.floor(rawLimit)) : 10
              const nodes = await tree.list(root)
              const hits = nodes
                .map((node) => ({ node, score: scoreNode(node, query) }))
                .filter((hit) => hit.score > 0)
                .sort((a, b) => b.score - a.score || b.node.timeMs - a.node.timeMs)
                .slice(0, limit)
              return jsonResult({ query, hits: hits.map((hit) => hit.node) })
            }
            case NAME.review: {
              const status = await tree.status(root)
              const nodeId = String(args.nodeId ?? '').trim() || headOrThrow(status)
              const nodes = await tree.list(root)
              const node = nodes.find((item) => item.id === nodeId)
              if (!node) return textResult(`节点 ${nodeId} 不存在`, true)
              const parentId = String(args.parentId ?? '').trim() || node.parentId
              if (!parentId) {
                const manifest = await tree.manifest(root, node.id)
                return jsonResult({
                  node: nodeLabel(node),
                  parentId: null,
                  diff: null,
                  manifest: args.detailed === true ? manifest.files : manifest.files.slice(0, 50),
                  totalBytes: manifest.totalBytes,
                })
              }
              const diff = await tree.diff(root, parentId, node.id)
              return jsonResult({
                node: nodeLabel(node),
                parentId,
                diff: diffSummary(diff),
                ...(args.detailed === true
                  ? { manifest: (await tree.manifest(root, node.id)).files }
                  : {}),
              })
            }
            case NAME.compare: {
              const from = String(args.from ?? '').trim()
              const to = String(args.to ?? '').trim()
              if (!from || !to) return textResult('from and to are required', true)
              return jsonResult(diffSummary(await tree.diff(root, from, to)))
            }
            case NAME.add: {
              const message = String(args.message ?? '')
                .trim()
                .slice(0, 200)
              if (!message) return textResult('message is required', true)
              const parentId = String(args.parentId ?? '').trim()
              const result = await tree.snapshot({
                root,
                sessionId: sessionId(ctx),
                message,
                ...(parentId ? { parentId } : {}),
              })
              emitTree(ctx, { root, nodeId: result.commitId, reason: 'snapshot' })
              return jsonResult(result)
            }
            case NAME.increment: {
              const status = await tree.status(root)
              const nodeId = String(args.nodeId ?? '').trim() || headOrThrow(status)
              const ref = String(args.ref ?? '').trim()
              const result = await tree.increment(root, nodeId, ref || undefined)
              emitTree(ctx, { root, reason: 'increment' })
              return jsonResult(result)
            }
            case NAME.checkout: {
              const nodeId = String(args.nodeId ?? '').trim()
              if (!nodeId) return textResult('nodeId is required', true)
              // Rewriting the whole worktree is destructive; the first call only
              // asks, and the approved re-entry carries `confirmApproved`.
              if (!ctx.confirmApproved) {
                return toolConfirmRequiredResult(NAME.checkout, TREE_CHECKOUT_CONFIRM_PROMPT)
              }
              const result = await tree.checkout(root, nodeId, sessionId(ctx))
              emitTree(ctx, { root, nodeId: result.commitId, reason: 'checkout' })
              return jsonResult({
                commitId: result.commitId,
                kind: result.kind,
                worktreePath: result.worktreePath,
                hasConversation: Boolean(result.conversation),
              })
            }
            case NAME.merge: {
              const status = await tree.status(root)
              const ours = String(args.ours ?? '').trim() || headOrThrow(status)
              const theirs = String(args.theirs ?? '').trim()
              if (!theirs) return textResult('theirs is required', true)
              const mode = args.mode === 'apply' ? 'apply' : 'plan'
              if (mode === 'plan') {
                return jsonResult(planSummary(await tree.mergePlan(root, ours, theirs)))
              }
              const policy = args.conflictPolicy === 'markers' ? 'markers' : 'abort'
              const result = await tree.mergeApply({
                root,
                sessionId: sessionId(ctx),
                ours,
                theirs,
                conflictPolicy: policy,
                ...(String(args.message ?? '').trim()
                  ? { message: String(args.message).trim().slice(0, 200) }
                  : {}),
              })
              if (result.applied) emitTree(ctx, { root, nodeId: result.commitId, reason: 'merge' })
              return jsonResult(result)
            }
            default:
              return textResult(`未知工具 ${def.name}`, true)
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return textResult(`${def.name}：${message}`, true)
        }
      },
    )
  }
}
