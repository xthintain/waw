import { workspacesApi } from '../services/api'
import { useUiStore } from '../stores/ui.store'
import { treeApi } from '../services/tree-api'

const PARK_KEY = 'waw.parkedWorkspaceSessionId'
const SESSION_KEY = 'waw.sessionId'
const treeSessionKey = (workspaceId: string, nodeId?: string): string =>
  nodeId ? `waw.treeSession.${workspaceId}.${nodeId}` : `waw.treeSession.${workspaceId}`

let hydratedKey = ''

export function parkWorkspaceChatSession(): void {
  try {
    if (sessionStorage.getItem(PARK_KEY) != null) return
    const current =
      sessionStorage.getItem(SESSION_KEY) || useUiStore.getState().activeSessionId || ''
    sessionStorage.setItem(PARK_KEY, current)
  } catch {
    // ignore
  }
}

export function unparkWorkspaceChatSession(): string | null {
  try {
    const parked = sessionStorage.getItem(PARK_KEY)
    if (parked == null) {
      return sessionStorage.getItem(SESSION_KEY)
    }
    sessionStorage.removeItem(PARK_KEY)
    return parked || null
  } catch {
    return null
  }
}

export function readTreeSessionId(
  workspaceId: string | null | undefined,
  nodeId?: string | null,
): string | null {
  if (!workspaceId) return null
  try {
    if (nodeId) {
      return sessionStorage.getItem(treeSessionKey(workspaceId, nodeId))
    }
    return sessionStorage.getItem(treeSessionKey(workspaceId))
  } catch {
    return null
  }
}

export function persistTreeSessionId(
  workspaceId: string,
  sessionId: string,
  nodeId?: string,
): void {
  sessionStorage.setItem(treeSessionKey(workspaceId, nodeId), sessionId)
}

export async function ensureTreeSessionId(workspaceId: string, nodeId?: string): Promise<string> {
  const existing = readTreeSessionId(workspaceId, nodeId)
  if (existing) return existing
  const created = await workspacesApi.createSession(workspaceId, '工程树对话')
  persistTreeSessionId(workspaceId, created.id, nodeId)
  return created.id
}

/** 把当前画布绑到该工程树节点自己的会话，并恢复节点上的对话（没有则清空该节点会话，不覆盖其它节点）。 */
export async function bindTreeNodeConversation(input: {
  workspaceId: string
  root: string
  commitId: string
}): Promise<string> {
  const sid = await ensureTreeSessionId(input.workspaceId, input.commitId)
  const key = `${input.workspaceId}:${input.commitId}:${sid}`
  parkWorkspaceChatSession()
  if (hydratedKey === key && useUiStore.getState().activeSessionId === sid) return sid
  await treeApi.switchTo(input.root, input.commitId, sid)
  hydratedKey = key
  useUiStore.getState().bindActiveSession(sid)
  return sid
}
