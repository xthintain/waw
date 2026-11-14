// UI 持久化键与读写：session/workspace 选择、工程树对话的停靠位。
//
// key 字符串是既有约定（waw.sessionId / waw.workspaceId / waw.parkedWorkspaceSessionId），
// 改名会让用户丢掉当前会话选择，禁止随意调整。
const SESSION_KEY = 'waw.sessionId'
/** 进入工程树对话前，把工作区当前会话停在这里，离开时还回画布 */
export const PARK_KEY = 'waw.parkedWorkspaceSessionId'
const WORKSPACE_KEY = 'waw.workspaceId'

export function persistSessionId(id: string | null): void {
  try {
    if (id) sessionStorage.setItem(SESSION_KEY, id)
    else sessionStorage.removeItem(SESSION_KEY)
  } catch {
    // ignore
  }
}

export function readPersistedSessionId(): string | null {
  try {
    return sessionStorage.getItem(SESSION_KEY)
  } catch {
    return null
  }
}

export function persistWorkspaceId(id: string | null): void {
  try {
    if (id) localStorage.setItem(WORKSPACE_KEY, id)
    else localStorage.removeItem(WORKSPACE_KEY)
  } catch {
    // ignore
  }
}

export function readPersistedWorkspaceId(): string | null {
  try {
    return localStorage.getItem(WORKSPACE_KEY)
  } catch {
    return null
  }
}
