/**
 * 每轮开始前把执行树的「位置」放回模型眼前。
 *
 * 树在磁盘上、完整内容在副栏；上下文压缩或恢复会话后，模型可能忘了自己做到
 * 哪个分支、哪个节点等确认。这里只注入一屏摘要：当前分支路径、当前节点的
 * tag、待确认与下一步、验证状态。按指纹替换，不累积。
 */
import type { TurnStartInput } from '../../agent/pipelines.js'
import type { ChainStage } from '../../plugin/module-handle.js'
import type { DesignTree } from '@waw/shared-types'
import { nextNode, pathOf, progressOf } from './tree.js'

export const DESIGN_SNAPSHOT_TAG = '[系统·执行树快照]'
/** Previous product name; conversations recorded before the rename may still carry it. */
export const LEGACY_DESIGN_SNAPSHOT_TAG = '[系统·设计树快照]'
const SNAPSHOT_TAGS = [DESIGN_SNAPSHOT_TAG, LEGACY_DESIGN_SNAPSHOT_TAG] as const

function isSnapshotText(text: string): boolean {
  return SNAPSHOT_TAGS.some((tag) => text.startsWith(tag))
}

const TAG_PREVIEW_MAX = 900

export interface DesignTurnStart {
  stage: ChainStage<TurnStartInput, TurnStartInput | Promise<TurnStartInput>>
}

/** Reads the tree the way the service does, so orphaned runs read as interrupted. */
export type DesignTreeReader = (sessionId?: string) => Promise<DesignTree | null>

function textOf(message: TurnStartInput['messages'][number]): string {
  if (!('content' in message) || message.content === undefined) return ''
  const content = message.content
  if (typeof content === 'string') return content
  return content.map((part) => (part.type === 'text' ? part.text : '')).join('')
}

export function designSnapshotText(tree: DesignTree, fingerprint: string): string {
  const { done, total, awaiting } = progressOf(tree)
  const current = tree.currentNodeId
    ? pathOf(tree, tree.currentNodeId).map((node) => node.title)
    : []
  const node = tree.currentNodeId
    ? tree.nodes.find((row) => row.id === tree.currentNodeId)
    : undefined
  const next = nextNode(tree)
  const verification = tree.verification
  const tag = node?.tag ?? ''
  const lines = [
    `${DESIGN_SNAPSHOT_TAG} ${tree.title}`,
    `快照: ${fingerprint}`,
    `进度: ${done}/${total} 已确认 · 待确认 ${awaiting} · 状态 ${tree.status} · revision ${tree.revision}`,
  ]
  if (current.length > 0) lines.push(`当前分支: ${current.join(' / ')}`)
  if (node) {
    lines.push(`当前节点: ${node.id} [${node.status}] ${node.title}`)
    lines.push(
      `tag: ${tag.length > TAG_PREVIEW_MAX ? `${tag.slice(0, TAG_PREVIEW_MAX)}…（完整内容在副栏）` : tag}`,
    )
  }
  if (next) lines.push(`下一可做: ${next.id} [${next.kind}] ${next.title}`)
  if (tree.execution?.status === 'interrupted') {
    lines.push(
      '执行: 上次并行实现被中断，残留进行中节点已回退待处理；可用 `cmd::design::run` 重新执行未完成单元。',
    )
  }
  if (verification) {
    const interrupted = verification.issues.some((issue) => issue.code === 'interrupted')
    if (interrupted) {
      // A verification the previous process or a stopped conversation left
      // running. The panel does not show it as a failure; the model is told
      // here, at the start of the next turn, to verify again before closing.
      lines.push(
        `验证: 上次完整性验证被中断，没有结论（revision ${verification.revision}）；继续之前先重新 verify，通过后才能 close。`,
      )
    } else {
      lines.push(
        `验证: ${verification.status}${verification.runId ? ` · run ${verification.runId}` : ''} · revision ${verification.revision}${verification.issues.length > 0 ? ` · ${verification.issues.length} issues` : ''}`,
      )
    }
  }
  lines.push(
    '规则: 一次只推进当前分支；complete_node 后自检并 confirm_node 确认，再推进下一个分支；收尾必须先 verify 通过再 close。整棵树在副栏，不要贴进聊天。',
  )
  return lines.join('\n')
}

export function createDesignTurnStart(
  readTree: DesignTreeReader,
  isEnabled: () => boolean = () => true,
): DesignTurnStart {
  return {
    stage: async (input, next) => {
      if (!isEnabled()) return next(input)
      const tree = await readTree(input.sessionId).catch(() => null)
      // Only an active tree drives the conversation. A finished one stays in the
      // pane for review; injecting it every turn would keep a closed design in
      // the model's way.
      if (!tree || tree.status !== 'active') return next(input)
      // `at` and the issue codes tell one verdict from the next at the same
      // revision (e.g. interrupted → failed), so a stale snapshot is replaced.
      const fingerprint = `${tree.id}@${tree.revision}@${tree.execution?.status ?? 'none'}@${tree.verification?.status ?? 'none'}@${tree.verification?.revision ?? '-'}@${tree.verification?.at ?? '-'}@${(tree.verification?.issues ?? []).map((issue) => issue.code).join(',')}`
      const fresh = input.messages.some((message) => {
        const text = textOf(message)
        return text.startsWith(DESIGN_SNAPSHOT_TAG) && text.includes(`快照: ${fingerprint}`)
      })
      if (fresh) return next(input)
      const messages = input.messages.filter((message) => !isSnapshotText(textOf(message)))
      messages.push({ role: 'user', content: designSnapshotText(tree, fingerprint) })
      return next({ ...input, messages })
    },
  }
}
