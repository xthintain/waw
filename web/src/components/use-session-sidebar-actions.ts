import { useState } from 'react'

import { llmHubApi, sessionsApi, workspaceApi, workspacesApi } from '../services/api'

import { persistSessionId, useUiStore } from '../stores/ui.store'

export function useSessionSidebarActions() {
  const activeSessionId = useUiStore((s) => s.activeSessionId)
  const activeWorkspaceId = useUiStore((s) => s.activeWorkspaceId)
  const setActiveWorkspaceId = useUiStore((s) => s.setActiveWorkspaceId)
  const openChatSession = useUiStore((s) => s.openChatSession)
  const bumpSessionList = useUiStore((s) => s.bumpSessionList)
  const setActiveSessionId = useUiStore((s) => s.setActiveSessionId)
  const [busy, setBusy] = useState(false)

  function resetActiveChat(): void {
    persistSessionId(null)
    setActiveSessionId(null)
    useUiStore.setState((s) => ({
      view: 'chat',
      sessionSwitchNonce: s.sessionSwitchNonce + 1,
    }))
  }

  async function onNew(workspaceId?: string | null): Promise<void> {
    setBusy(true)
    try {
      const wid = workspaceId ?? activeWorkspaceId
      if (wid) setActiveWorkspaceId(wid)
      const s = wid ? await workspacesApi.createSession(wid) : await workspaceApi.createSession()
      // 新建会话立即写入 Hub 模型默认推理强度，避免与模型配置脱节
      try {
        const snap = await llmHubApi.snapshot()
        const stored = sessionStorage.getItem(MODEL_STORAGE_KEY)
        const model =
          (stored ? snap.models.find((m) => m.id === stored) : undefined) ??
          snap.models.find((m) => m.id === snap.activeModelId) ??
          snap.models[0]
        if (model) {
          await sessionsApi.updateMeta(s.id, {
            activeModelId: model.id,
            reasoningEffort: model.defaultReasoningEffort,
          })
          sessionStorage.setItem(MODEL_STORAGE_KEY, model.id)
        }
      } catch {
        // 元数据失败不阻断建会话
      }
      bumpSessionList()
      openChatSession(s.id)
    } finally {
      setBusy(false)
    }
  }

  /** 按项目根清空：只删该组内未归档会话 */
  async function onClearGroup(sessionIds: string[]): Promise<void> {
    if (sessionIds.length === 0) return
    setBusy(true)
    try {
      for (const id of sessionIds) {
        await workspaceApi.deleteSession(id)
      }
      if (activeSessionId && sessionIds.includes(activeSessionId)) resetActiveChat()
      bumpSessionList()
    } finally {
      setBusy(false)
    }
  }

  async function onDelete(id: string): Promise<void> {
    setBusy(true)
    try {
      await workspaceApi.deleteSession(id)
      if (activeSessionId === id) resetActiveChat()
      bumpSessionList()
    } finally {
      setBusy(false)
    }
  }

  async function onArchive(id: string): Promise<void> {
    setBusy(true)
    try {
      await workspaceApi.archiveSession(id)
      if (activeSessionId === id) resetActiveChat()
      bumpSessionList()
    } finally {
      setBusy(false)
    }
  }

  async function onUnarchive(id: string): Promise<void> {
    setBusy(true)
    try {
      await workspaceApi.unarchiveSession(id)
      bumpSessionList()
    } finally {
      setBusy(false)
    }
  }

  return {
    busy,
    onNew,
    onClearGroup,
    onDelete,
    onArchive,
    onUnarchive,
    openChatSession,
    activeSessionId,
  }
}

const MODEL_STORAGE_KEY = 'waw.chat.modelId'
