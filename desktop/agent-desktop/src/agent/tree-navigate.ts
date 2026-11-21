/**
 * "Enter this node": the one action behind a click in the node tree, the
 * sidebar timeline and the branch consumer's automatic jump.
 *
 * Entering means switching to focus mode on the node's own conversation. The
 * files only move when the node is NOT the one the working tree already
 * matches — those clicks are a restore, with the same whole-tree semantics as
 * the restore dialog, and the node's conversation replaces the transcript.
 */
import { emptySession } from '../fixtures'
import type { Action } from '../store/actions'
import type { TuiTimelineNode } from './tui-types'
import { closeNodeTree, restoreTree } from './tree-store'

export type NavigateDeps = {
  dispatch: (action: Action) => void
  /** Whether this conversation is already part of the desktop state. */
  hasSession: (id: string) => boolean
}

export type NavigateInput = {
  projectId: string
  location: string
  node: TuiTimelineNode
  /** Restore the node's files before entering. False = the tree already matches. */
  restore: boolean
}

export type NavigateResult = { ok: true; sessionId: string } | { ok: false; message: string }

function attachConversation(input: NavigateInput, sessionId: string, deps: NavigateDeps): void {
  if (deps.hasSession(sessionId)) {
    // The transcript on screen may be a pre-restore copy of the same chat.
    if (input.restore) deps.dispatch({ type: 'reload-session', sessionId })
  } else {
    deps.dispatch({
      type: 'attach-session',
      session: {
        ...emptySession(input.projectId, input.node.message || '回溯的对话', sessionId),
        bodyLoaded: false,
      },
    })
  }
  deps.dispatch({ type: 'select-session', id: sessionId })
  deps.dispatch({ type: 'mode', mode: 'focus' })
  closeNodeTree()
}

export async function enterNodeInFocus(
  input: NavigateInput,
  deps: NavigateDeps,
): Promise<NavigateResult> {
  const { node } = input

  if (!input.restore) {
    // HEAD, or a node whose files are already in place: only the conversation
    // moves. A node with no conversation needs the restore path, which is the
    // host's way of opening an empty one for it.
    if (node.sessionId) {
      attachConversation(input, node.sessionId, deps)
      return { ok: true, sessionId: node.sessionId }
    }
    if (!node.restorable) {
      return { ok: false, message: '这个节点没有可恢复的文件清单，也没有对话。' }
    }
  }

  if (!node.restorable) {
    return { ok: false, message: '这个节点没有可恢复的文件清单。' }
  }
  const reply = await restoreTree(input.projectId, input.location, node.id)
  if (!reply.ok || !reply.sessionId) {
    return { ok: false, message: reply.message ?? '回溯失败' }
  }
  attachConversation(input, reply.sessionId, deps)
  return { ok: true, sessionId: reply.sessionId }
}
