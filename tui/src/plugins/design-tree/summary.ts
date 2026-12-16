import type { DesignTree } from '@waw/shared-types'
import { nextNode, pathOf } from './tree.js'
import { verificationForModel } from './verification-plan.js'

/** Compact summary the model gets back from most mutating tools. */
export function summaryForModel(tree: DesignTree | null): Record<string, unknown> {
  if (!tree) return { tree: null }
  const current = tree.currentNodeId
    ? pathOf(tree, tree.currentNodeId)
        .map((node) => node.title)
        .join(' / ')
    : null
  const inProgress = tree.nodes.find((node) => node.status === 'in_progress')
  const awaiting = tree.nodes.filter((node) => node.status === 'awaiting_confirmation')
  const next = nextNode(tree)
  return {
    tree: {
      id: tree.id,
      title: tree.title,
      status: tree.status,
      revision: tree.revision,
      progress: {
        total: tree.nodes.length,
        done: tree.nodes.filter((node) => node.status === 'done').length,
        awaiting: awaiting.length,
      },
      currentBranch: current,
      inProgress: inProgress ? { id: inProgress.id, title: inProgress.title } : null,
      awaitingConfirmation: awaiting.map((node) => ({ id: node.id, title: node.title })),
      nextUp: next ? { id: next.id, title: next.title, kind: next.kind } : null,
      verification: verificationForModel(tree.verification),
      hint: '整棵树在桌面右侧副栏的「执行树」页签里，不要贴进聊天。一次只推进一个分支：start_node → 实现 → complete_node → 自检后 confirm_node。收尾前必须 verify。',
    },
  }
}
