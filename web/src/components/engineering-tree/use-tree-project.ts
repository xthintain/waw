// 工程树「项目域」：项目列表/激活、树装载、快照、网盘同步与进入节点对话。
//
// 页面只留 UI 状态与渲染；这里的调用顺序与日志事件名保持原样（tree.*.ui / tree.*.rpc）。
import { useCallback, useEffect, useRef, useState } from 'react'
import type { WorkspaceProject } from '@waw/shared-types'
import { formatApiError, workspacesApi } from '../../services/api'
import { treeApi, type NetdiskAuditEvent, type NetdiskStatus } from '../../services/tree-api'
import { useEngineeringTreeStore } from '../../stores/engineering-tree.store'
import { useUiStore } from '../../stores/ui.store'
import { bindTreeNodeConversation, readTreeSessionId } from '../../lib/tree-chat-session'
import { createLogger } from '../../shared/logger'
import { decorateNodes, projectNameFromRoot, sameRoot } from './tree-display'

const log = createLogger('EngineeringTreePage')
const remote = { layer: 'remote' as const, detail: 'basic' as const }

export function useTreeProject() {
  const setView = useUiStore((s) => s.setView)
  const activeWorkspaceId = useUiStore((s) => s.activeWorkspaceId)
  const setActiveWorkspaceId = useUiStore((s) => s.setActiveWorkspaceId)

  const setNodes = useEngineeringTreeStore((s) => s.setNodes)
  const selectedNodeId = useEngineeringTreeStore((s) => s.selectedNodeId)
  const setSelectedNodeId = useEngineeringTreeStore((s) => s.setSelectedNodeId)
  const setCurrentCheckoutId = useEngineeringTreeStore((s) => s.setCurrentCheckoutId)
  const setBusy = useEngineeringTreeStore((s) => s.setBusy)
  const setOperationPhase = useEngineeringTreeStore((s) => s.setOperationPhase)
  const setError = useEngineeringTreeStore((s) => s.setError)
  const setWorkspace = useEngineeringTreeStore((s) => s.setWorkspace)
  const workspaceRoot = useEngineeringTreeStore((s) => s.workspaceRoot)

  const [status, setStatus] = useState<{ branch: string; remoteRoot: string } | null>(null)
  const [projects, setProjects] = useState<WorkspaceProject[]>([])
  const [projectBusy, setProjectBusy] = useState(false)
  const [projectError, setProjectError] = useState<string | null>(null)
  const [netdisk, setNetdisk] = useState<NetdiskStatus | null>(null)
  const [auditEvents, setAuditEvents] = useState<NetdiskAuditEvent[] | null>(null)
  const [auditBusy, setAuditBusy] = useState(false)
  const [tokenDraft, setTokenDraft] = useState('')
  const [netdiskBusy, setNetdiskBusy] = useState(false)
  const [device, setDevice] = useState<{
    deviceCode: string
    userCode: string
    verificationUrl: string
    qrcodeUrl?: string
  } | null>(null)

  const selectedNodeIdRef = useRef<string | null>(selectedNodeId)
  useEffect(() => {
    selectedNodeIdRef.current = selectedNodeId
  }, [selectedNodeId])

  const preferredRootRef = useRef<string | null>(null)
  const treeLoadGen = useRef(0)

  const activeProject = projects.find((p) => p.id === activeWorkspaceId) ?? null

  const loadProjects = useCallback(async (): Promise<WorkspaceProject[]> => {
    const list = await workspacesApi.list()
    setProjects(list)
    return list
  }, [])

  const loadTree = useCallback(
    async (root: string, opts?: { selectCheckout?: boolean }): Promise<void> => {
      const gen = treeLoadGen.current
      preferredRootRef.current = root
      const init = await treeApi.init({ root })
      if (gen !== treeLoadGen.current) return
      log.info('tree.mount.ui', {
        ...remote,
        event: 'tree.mount.ui',
        origin: init.origin,
        imported: init.imported ?? 0,
        backupOnce: Boolean(init.backupOnce),
        project: projectNameFromRoot(root),
      })
      const st = await treeApi.status(root)
      if (gen !== treeLoadGen.current) return
      setStatus({ branch: st.branch, remoteRoot: st.remoteRoot ?? '' })
      const list = await treeApi.list(root)
      if (gen !== treeLoadGen.current) return
      const decorated = decorateNodes(list.nodes)
      setNodes(decorated)
      const saved = await treeApi.currentCheckout(root)
      if (gen !== treeLoadGen.current) return
      const checkoutId = saved ?? list.nodes[list.nodes.length - 1]?.commitId ?? null
      setCurrentCheckoutId(checkoutId)
      if ((opts?.selectCheckout || !selectedNodeIdRef.current) && checkoutId) {
        setSelectedNodeId(checkoutId)
      }
      const nd = await treeApi.netdiskStatus(root).catch(() => null)
      if (gen !== treeLoadGen.current) return
      setNetdisk(nd)
    },
    [setCurrentCheckoutId, setNodes, setSelectedNodeId],
  )

  const resolveRoot = useCallback(
    async (knownProjects?: WorkspaceProject[]): Promise<string> => {
      const list = knownProjects ?? (projects.length > 0 ? projects : await loadProjects())
      const picked =
        (activeWorkspaceId ? list.find((p) => p.id === activeWorkspaceId) : undefined) ??
        (workspaceRoot ? list.find((p) => sameRoot(p.primaryRoot, workspaceRoot)) : undefined) ??
        list[0]
      if (!picked?.primaryRoot) {
        throw new Error('没有可用工程树项目，请先打开或创建项目')
      }
      setWorkspace(picked.id, picked.primaryRoot)
      if (picked.id && picked.id !== activeWorkspaceId) setActiveWorkspaceId(picked.id)
      return picked.primaryRoot
    },
    [workspaceRoot, projects, activeWorkspaceId, loadProjects, setWorkspace, setActiveWorkspaceId],
  )

  const reload = useCallback(async () => {
    const gen = treeLoadGen.current
    setBusy(true)
    setError(null)
    try {
      const list = await loadProjects()
      if (gen !== treeLoadGen.current) return
      const preferred = preferredRootRef.current
      if (preferred) {
        const match = list.find((p) => sameRoot(p.primaryRoot, preferred))
        if (!match) return
        setActiveWorkspaceId(match.id)
        setWorkspace(match.id, match.primaryRoot)
        await loadTree(match.primaryRoot)
        return
      }
      if (list.length === 0) {
        setNodes([])
        setCurrentCheckoutId(null)
        setSelectedNodeId(null)
        setStatus(null)
        setNetdisk(null)
        return
      }
      const root = await resolveRoot(list)
      if (gen !== treeLoadGen.current) return
      await loadTree(root)
    } catch (e) {
      if (gen !== treeLoadGen.current) return
      setError(formatApiError(e))
    } finally {
      if (gen === treeLoadGen.current) setBusy(false)
    }
  }, [
    loadProjects,
    resolveRoot,
    loadTree,
    setBusy,
    setError,
    setActiveWorkspaceId,
    setWorkspace,
    setNodes,
    setCurrentCheckoutId,
    setSelectedNodeId,
  ])

  const didInitialLoadRef = useRef(false)
  useEffect(() => {
    if (didInitialLoadRef.current) return
    didInitialLoadRef.current = true
    void reload()
  }, [reload])

  const activateProject = useCallback(
    async (project: WorkspaceProject): Promise<void> => {
      treeLoadGen.current += 1
      preferredRootRef.current = project.primaryRoot
      setActiveWorkspaceId(project.id)
      setWorkspace(project.id, project.primaryRoot)
      setSelectedNodeId(null)
      selectedNodeIdRef.current = null
      setCurrentCheckoutId(null)
      setStatus(null)
      setNetdisk(null)
      setAuditEvents(null)
      setBusy(true)
      setError(null)
      try {
        await loadTree(project.primaryRoot, { selectCheckout: true })
      } catch (e) {
        setError(formatApiError(e))
      } finally {
        setBusy(false)
      }
    },
    [
      loadTree,
      setActiveWorkspaceId,
      setBusy,
      setCurrentCheckoutId,
      setError,
      setSelectedNodeId,
      setWorkspace,
    ],
  )

  const selectProject = useCallback(
    async (projectId: string): Promise<void> => {
      const project = projects.find((p) => p.id === projectId)
      if (!project) return
      await activateProject(project)
    },
    [projects, activateProject],
  )

  const createProject = useCallback(
    async (
      values: { name: string; primaryRoot: string; extraRoots: string[] },
      opts?: { onCreated?: () => void },
    ): Promise<boolean> => {
      treeLoadGen.current += 1
      preferredRootRef.current = values.primaryRoot
      setProjectBusy(true)
      setProjectError(null)
      setError(null)
      try {
        const project = await workspacesApi.create(values)
        preferredRootRef.current = project.primaryRoot
        const next = await loadProjects()
        setProjects(next.some((p) => p.id === project.id) ? next : [project, ...next])
        opts?.onCreated?.()
        setActiveWorkspaceId(project.id)
        setWorkspace(project.id, project.primaryRoot)
        setSelectedNodeId(null)
        selectedNodeIdRef.current = null
        setCurrentCheckoutId(null)
        setStatus(null)
        setNetdisk(null)
        setBusy(true)
        try {
          await loadTree(project.primaryRoot, { selectCheckout: true })
        } finally {
          setBusy(false)
        }
        return true
      } catch (e) {
        preferredRootRef.current = null
        setProjectError(formatApiError(e))
        return false
      } finally {
        setProjectBusy(false)
      }
    },
    [
      loadProjects,
      loadTree,
      setActiveWorkspaceId,
      setBusy,
      setCurrentCheckoutId,
      setError,
      setSelectedNodeId,
      setWorkspace,
    ],
  )

  const openExistingRoot = useCallback(
    async (path: string): Promise<void> => {
      treeLoadGen.current += 1
      preferredRootRef.current = path
      setProjectBusy(true)
      setProjectError(null)
      setError(null)
      try {
        const list = await loadProjects()
        const existing = list.find((p) => sameRoot(p.primaryRoot, path))
        if (existing) {
          log.info('tree.open.ui', {
            ...remote,
            event: 'tree.open.ui',
            reused: true,
            project: existing.name,
          })
          await activateProject(existing)
          return
        }
        await createProject({
          name: projectNameFromRoot(path),
          primaryRoot: path,
          extraRoots: [],
        })
      } catch (e) {
        preferredRootRef.current = null
        setError(formatApiError(e))
      } finally {
        setProjectBusy(false)
      }
    },
    [activateProject, createProject, loadProjects, setError],
  )

  const snapshot = useCallback(
    async (message: string): Promise<boolean> => {
      if (!message.trim()) return false
      setBusy(true)
      setOperationPhase('snapshotting')
      setError(null)
      try {
        const root = await resolveRoot()
        const res = await treeApi.snapshot(root, message.trim(), {
          archive: true,
          sessionId: selectedNodeId
            ? (readTreeSessionId(activeWorkspaceId, selectedNodeId) ?? undefined)
            : undefined,
          parentId: selectedNodeId ?? undefined,
        })
        log.info('tree.snapshot.ui', { ...remote, event: 'tree.snapshot.ui', forked: res.forked })
        const list = await treeApi.list(root)
        setNodes(decorateNodes(list.nodes))
        setCurrentCheckoutId(res.commitId)
        setSelectedNodeId(res.commitId)
        return true
      } catch (e) {
        setError(formatApiError(e))
        return false
      } finally {
        setBusy(false)
        setOperationPhase('idle')
      }
    },
    [
      activeWorkspaceId,
      resolveRoot,
      selectedNodeId,
      setBusy,
      setCurrentCheckoutId,
      setError,
      setNodes,
      setOperationPhase,
      setSelectedNodeId,
    ],
  )

  const loginNetdisk = useCallback(async (): Promise<void> => {
    setNetdiskBusy(true)
    setError(null)
    try {
      const d = await treeApi.netdiskBegin()
      log.info('tree.netdisk.begin.ui', { ...remote, event: 'tree.netdisk.begin.ui' })
      setDevice({
        deviceCode: d.deviceCode,
        userCode: d.userCode,
        verificationUrl: d.verificationUrl,
        qrcodeUrl: d.qrcodeUrl,
      })
      const root = await resolveRoot()
      const deadline = Date.now() + 5 * 60_000
      const step = Math.max(3, d.interval || 5) * 1000
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, step))
        try {
          await treeApi.netdiskPoll(d.deviceCode, root)
          setDevice(null)
          setNetdisk(await treeApi.netdiskStatus(root))
          return
        } catch {
          // authorization_pending
        }
      }
      throw new Error('登录超时，请重试')
    } catch (e) {
      setError(formatApiError(e))
    } finally {
      setNetdiskBusy(false)
    }
  }, [resolveRoot, setError])

  const confirmNetdisk = useCallback(async (): Promise<void> => {
    if (!tokenDraft.trim()) return
    setNetdiskBusy(true)
    setError(null)
    try {
      const root = await resolveRoot()
      await treeApi.netdiskImport(root, tokenDraft.trim())
      log.info('tree.netdisk.import.ui', { ...remote, event: 'tree.netdisk.import.ui' })
      setTokenDraft('')
      setNetdisk(await treeApi.netdiskStatus(root))
    } catch (e) {
      setError(formatApiError(e))
    } finally {
      setNetdiskBusy(false)
    }
  }, [resolveRoot, setError, tokenDraft])

  const flushNetdisk = useCallback(async (): Promise<void> => {
    setNetdiskBusy(true)
    setOperationPhase('syncing')
    setError(null)
    try {
      const root = await resolveRoot()
      await treeApi.netdiskSync(root)
      log.info('tree.netdisk.sync.ui', { ...remote, event: 'tree.netdisk.sync.ui' })
      setNetdisk(await treeApi.netdiskStatus(root))
    } catch (e) {
      setError(formatApiError(e))
    } finally {
      setNetdiskBusy(false)
      setOperationPhase('idle')
    }
  }, [resolveRoot, setError, setOperationPhase])

  const loadSyncAudit = useCallback(
    async (commitId: string): Promise<void> => {
      setAuditBusy(true)
      try {
        const root = await resolveRoot()
        const result = await treeApi.netdiskAudit(root, commitId)
        if (selectedNodeIdRef.current !== commitId) return
        setAuditEvents(result.events)
      } catch (e) {
        if (selectedNodeIdRef.current === commitId) {
          setAuditEvents(null)
          setError(formatApiError(e))
        }
      } finally {
        setAuditBusy(false)
      }
    },
    [resolveRoot, setError],
  )

  useEffect(() => {
    setAuditEvents(null)
    if (!selectedNodeId) return
    void loadSyncAudit(selectedNodeId)
  }, [selectedNodeId, loadSyncAudit])

  const enterConversation = useCallback(async (): Promise<void> => {
    const nodeId = selectedNodeId
    if (!nodeId) return
    if (useEngineeringTreeStore.getState().operationPhase === 'restoring') return
    const workspaceId = activeWorkspaceId
    if (!workspaceId) {
      setError('没有可用工程树项目')
      return
    }
    setBusy(true)
    setOperationPhase('restoring')
    setError(null)
    try {
      const root = await resolveRoot()
      await bindTreeNodeConversation({ workspaceId, root, commitId: nodeId })
      log.info('tree.switch.ui', { ...remote, event: 'tree.switch.ui' })
      setCurrentCheckoutId(nodeId)
      setView('treeChat')
    } catch (e) {
      setError(formatApiError(e))
    } finally {
      setBusy(false)
      setOperationPhase('idle')
    }
  }, [
    activeWorkspaceId,
    resolveRoot,
    selectedNodeId,
    setBusy,
    setCurrentCheckoutId,
    setError,
    setOperationPhase,
    setView,
  ])

  return {
    projects,
    activeProject,
    status,
    projectBusy,
    projectError,
    setProjectError,
    netdisk,
    auditEvents,
    auditBusy,
    netdiskBusy,
    device,
    tokenDraft,
    setTokenDraft,
    reload,
    selectProject,
    createProject,
    openExistingRoot,
    snapshot,
    loginNetdisk,
    confirmNetdisk,
    flushNetdisk,
    loadSyncAudit,
    enterConversation,
  }
}
