// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  closePopover,
  getHolographicUi,
  openPopover,
  resetHolographicUi,
} from '../../agent/holographic-ui-store'
import { emptySession, makeProject } from '../../fixtures'
import type { Project, Session } from '../../types'

const hostMocks = vi.hoisted(() => ({
  connected: true,
  tuiNewSession:
    vi.fn<
      (opts?: { projectId?: string; title?: string }) => Promise<{ ok: boolean; id?: string }>
    >(),
  tuiPatchSessionMeta: vi.fn().mockResolvedValue(true),
  tuiUpsertProject: vi.fn().mockResolvedValue(true),
  tuiDeleteProject: vi.fn().mockResolvedValue(true),
  tuiDeleteSession: vi.fn().mockResolvedValue(true),
  subscribeTuiHost: vi.fn(() => () => {}),
}))

const mockStore = vi.hoisted(() => ({
  projects: [] as Project[],
  sessions: [] as Session[],
  activeSessionId: '',
  dispatch: vi.fn(),
}))

vi.mock('../../agent/tui-host-api', () => ({
  isTuiHostConnected: () => hostMocks.connected,
  tuiNewSession: hostMocks.tuiNewSession,
  tuiPatchSessionMeta: hostMocks.tuiPatchSessionMeta,
  tuiUpsertProject: hostMocks.tuiUpsertProject,
  tuiDeleteProject: hostMocks.tuiDeleteProject,
  tuiDeleteSession: hostMocks.tuiDeleteSession,
  subscribeTuiHost: hostMocks.subscribeTuiHost,
}))

vi.mock('../../store', () => ({
  useDesktop: () => ({
    state: {
      projects: mockStore.projects,
      sessions: mockStore.sessions,
      activeSessionId: mockStore.activeSessionId,
      runsBySession: {},
      lastRun: null,
    },
    dispatch: mockStore.dispatch,
  }),
  sessionRun: () => null,
}))

vi.mock('../../llm/store', () => ({
  getLlmHub: () => ({ activeModelId: 'model-test' }),
}))

vi.mock('../../llm/session-models', () => ({
  setSessionModel: vi.fn(),
  forgetSessionModel: vi.fn(),
}))

vi.mock('../../sidebar/Mark', () => ({ Mark: () => <div data-testid="mark" /> }))
vi.mock('../../sidebar/ModeDock', () => ({ ModeDock: () => <div data-testid="mode-dock" /> }))
vi.mock('../../sidebar/PluginSlot', () => ({ PluginSlot: () => <div data-testid="plugin-slot" /> }))
vi.mock('../../sidebar/WorkspaceActions', () => ({
  WorkspaceActions: () => <div data-testid="workspace-actions" />,
}))
vi.mock('../../sidebar/SidebarArrange', () => ({
  SidebarArrange: () => <div data-testid="sidebar-arrange" />,
}))
vi.mock('../../sidebar/TreeTimeline', () => ({ TreeTimeline: () => null }))
vi.mock('../../sidebar/ParallelSessionRows', () => ({ ParallelSessionRows: () => null }))

import { SessionList } from '../../sidebar/SessionList'
import { WorkspacePopover } from './WorkspacePopover'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createMemoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    clear() {
      data.clear()
    },
    getItem(key) {
      return data.get(key) ?? null
    },
    key(index) {
      return [...data.keys()][index] ?? null
    },
    removeItem(key) {
      data.delete(key)
    },
    setItem(key, value) {
      data.set(key, String(value))
    },
  }
}

const REMOTE_PROJECT: Project = makeProject({
  id: 'remote-1',
  name: 'prod-node',
  kind: 'remote',
  location: 'ssh://root@10.0.0.2/srv/app',
})

const LOCAL_PROJECT: Project = makeProject({
  id: 'local-1',
  name: 'my-repo',
  kind: 'local',
  location: '/work/my-repo',
})

beforeEach(() => {
  vi.stubGlobal('localStorage', createMemoryStorage())
  resetHolographicUi()
  hostMocks.connected = true
  hostMocks.tuiNewSession.mockReset()
  hostMocks.tuiPatchSessionMeta.mockClear()
  mockStore.dispatch.mockClear()
  mockStore.projects = [REMOTE_PROJECT, LOCAL_PROJECT]
  mockStore.sessions = []
  mockStore.activeSessionId = ''
})

afterEach(() => {
  cleanup()
  resetHolographicUi()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('WorkspacePopover.selectRemoteProject', () => {
  it('does not reuse archived sessions and creates a new remote session instead', async () => {
    const archivedSession: Session = {
      ...emptySession(REMOTE_PROJECT.id, '旧归档会话', 'srv-archived', 'model-test'),
      archived: true,
    }
    mockStore.sessions = [archivedSession]
    hostMocks.tuiNewSession.mockResolvedValue({ ok: true, id: 'srv-fresh' })

    openPopover('workspace')
    const { container } = render(<WorkspacePopover />)
    const pill = container.querySelector('.workspace-remote-pill') as HTMLButtonElement

    fireEvent.click(pill)

    await waitFor(() => {
      expect(hostMocks.tuiNewSession).toHaveBeenCalledTimes(1)
      expect(mockStore.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'add-session',
          session: expect.objectContaining({ id: 'srv-fresh', projectId: REMOTE_PROJECT.id }),
        }),
      )
    })
    expect(getHolographicUi().activePopover).toBeNull()
  })

  it('selects the unarchived session when archived and active sessions coexist', () => {
    const archivedSession: Session = {
      ...emptySession(REMOTE_PROJECT.id, '旧归档会话', 'srv-archived', 'model-test'),
      archived: true,
    }
    const activeSession: Session = {
      ...emptySession(REMOTE_PROJECT.id, '活跃会话', 'srv-active', 'model-test'),
      archived: false,
    }
    mockStore.sessions = [archivedSession, activeSession]

    openPopover('workspace')
    const { container } = render(<WorkspacePopover />)
    const pill = container.querySelector('.workspace-remote-pill') as HTMLButtonElement

    fireEvent.click(pill)

    expect(hostMocks.tuiNewSession).not.toHaveBeenCalled()
    expect(mockStore.dispatch).toHaveBeenCalledWith({
      type: 'select-session',
      id: 'srv-active',
    })
    expect(getHolographicUi().activePopover).toBeNull()
  })

  it('prevents duplicate concurrent tuiNewSession calls on rapid double-click', async () => {
    const pending = deferred<{ ok: boolean; id?: string }>()
    hostMocks.tuiNewSession.mockReturnValue(pending.promise)

    openPopover('workspace')
    const { container } = render(<WorkspacePopover />)
    const pill = container.querySelector('.workspace-remote-pill') as HTMLButtonElement

    fireEvent.click(pill)
    expect(pill.disabled).toBe(true)
    fireEvent.click(pill)

    expect(hostMocks.tuiNewSession).toHaveBeenCalledTimes(1)

    await act(async () => {
      pending.resolve({ ok: true, id: 'srv-once' })
      await pending.promise
    })

    expect(mockStore.dispatch).toHaveBeenCalledTimes(1)
    expect(mockStore.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'add-session',
        session: expect.objectContaining({ id: 'srv-once' }),
      }),
    )
    expect(getHolographicUi().activePopover).toBeNull()
  })

  it('shows an inline error and creates no orphan session when tuiNewSession returns ok:false', async () => {
    hostMocks.tuiNewSession.mockResolvedValue({ ok: false })

    openPopover('workspace')
    const { container } = render(<WorkspacePopover />)
    const pill = container.querySelector('.workspace-remote-pill') as HTMLButtonElement

    fireEvent.click(pill)

    await waitFor(() => {
      const alert = container.querySelector('.workspace-remote-error')
      expect(alert).not.toBeNull()
      expect(alert?.textContent).toContain('创建远端会话失败')
    })
    expect(mockStore.dispatch).not.toHaveBeenCalled()
    expect(getHolographicUi().activePopover).toBe('workspace')
    expect(pill.disabled).toBe(false)

    // Dismiss clears the inline alert.
    fireEvent.click(container.querySelector('.workspace-remote-error-dismiss')!)
    expect(container.querySelector('.workspace-remote-error')).toBeNull()
  })

  it('shows an inline error and creates no orphan session when tuiNewSession returns ok:true without id', async () => {
    hostMocks.tuiNewSession.mockResolvedValue({ ok: true })

    openPopover('workspace')
    const { container } = render(<WorkspacePopover />)
    const pill = container.querySelector('.workspace-remote-pill') as HTMLButtonElement

    fireEvent.click(pill)

    await waitFor(() => {
      expect(container.querySelector('.workspace-remote-error')).not.toBeNull()
    })
    expect(mockStore.dispatch).not.toHaveBeenCalled()
    expect(getHolographicUi().activePopover).toBe('workspace')
  })

  it('shows an inline error and creates no orphan session when tuiNewSession rejects', async () => {
    hostMocks.tuiNewSession.mockRejectedValue(new Error('network down'))

    openPopover('workspace')
    const { container } = render(<WorkspacePopover />)
    const pill = container.querySelector('.workspace-remote-pill') as HTMLButtonElement

    fireEvent.click(pill)

    await waitFor(() => {
      expect(container.querySelector('.workspace-remote-error')).not.toBeNull()
    })
    expect(mockStore.dispatch).not.toHaveBeenCalled()
    expect(getHolographicUi().activePopover).toBe('workspace')
  })

  it('only attaches session without stealing focus or closing a reopened popover on late response', async () => {
    const pending = deferred<{ ok: boolean; id?: string }>()
    hostMocks.tuiNewSession.mockReturnValue(pending.promise)

    openPopover('workspace')
    const { container } = render(<WorkspacePopover />)
    const pill = container.querySelector('.workspace-remote-pill') as HTMLButtonElement

    fireEvent.click(pill)

    // User closes the popover and reopens a fresh one before the request resolves.
    act(() => {
      closePopover()
    })
    act(() => {
      openPopover('workspace')
    })

    await act(async () => {
      pending.resolve({ ok: true, id: 'srv-late' })
      await pending.promise
    })

    expect(mockStore.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'attach-session',
        session: expect.objectContaining({ id: 'srv-late', projectId: REMOTE_PROJECT.id }),
      }),
    )
    expect(mockStore.dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'add-session' }),
    )
    expect(getHolographicUi().activePopover).toBe('workspace')
  })

  it('creates a local session immediately when offline/demo mode', () => {
    hostMocks.connected = false

    openPopover('workspace')
    const { container } = render(<WorkspacePopover />)
    const pill = container.querySelector('.workspace-remote-pill') as HTMLButtonElement

    fireEvent.click(pill)

    expect(hostMocks.tuiNewSession).not.toHaveBeenCalled()
    expect(mockStore.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'add-session',
        session: expect.objectContaining({ projectId: REMOTE_PROJECT.id }),
      }),
    )
    expect(getHolographicUi().activePopover).toBeNull()
  })

  it('closes only on backdrop mousedown and does not stopPropagation inside popover', () => {
    openPopover('workspace')
    const { container } = render(<WorkspacePopover />)

    const backdrop = container.querySelector('.workspace-popover-backdrop') as HTMLElement
    const dialog = container.querySelector('.workspace-popover') as HTMLElement

    const insideEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    const stopSpy = vi.spyOn(insideEvent, 'stopPropagation')
    act(() => {
      dialog.dispatchEvent(insideEvent)
    })
    expect(stopSpy).not.toHaveBeenCalled()
    expect(getHolographicUi().activePopover).toBe('workspace')

    fireEvent.mouseDown(backdrop)
    expect(getHolographicUi().activePopover).toBeNull()
  })
})

describe('SessionList.newChatInProject', () => {
  const triggerNewChat = (container: HTMLElement) => {
    const projectHead = container.querySelector('.project-head') as HTMLElement
    fireEvent.contextMenu(projectHead, { clientX: 20, clientY: 20 })
    const newChatBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('.row-menu [role="menuitem"]'),
    ).find((btn) => btn.textContent?.includes('新增对话'))
    expect(newChatBtn).toBeDefined()
    fireEvent.click(newChatBtn!)
  }

  it('guards against concurrent double creation via context menu', async () => {
    const pending = deferred<{ ok: boolean; id?: string }>()
    hostMocks.tuiNewSession.mockReturnValue(pending.promise)

    openPopover('workspace')
    const { container } = render(<SessionList />)

    triggerNewChat(container)
    triggerNewChat(container)

    expect(hostMocks.tuiNewSession).toHaveBeenCalledTimes(1)

    await act(async () => {
      pending.resolve({ ok: true, id: 'srv-menu-1' })
      await pending.promise
    })

    expect(mockStore.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'add-session',
        session: expect.objectContaining({ id: 'srv-menu-1' }),
      }),
    )
    expect(getHolographicUi().activePopover).toBeNull()
  })

  it('shows a dismissible inline error and creates no orphan session on failure', async () => {
    hostMocks.tuiNewSession.mockResolvedValue({ ok: false })

    openPopover('workspace')
    const { container } = render(<SessionList />)

    triggerNewChat(container)

    await waitFor(() => {
      const alert = container.querySelector('.workspace-remote-error')
      expect(alert).not.toBeNull()
      expect(alert?.textContent).toContain('创建会话失败')
    })
    expect(mockStore.dispatch).not.toHaveBeenCalled()
    expect(getHolographicUi().activePopover).toBe('workspace')

    fireEvent.click(container.querySelector('.workspace-remote-error-dismiss')!)
    expect(container.querySelector('.workspace-remote-error')).toBeNull()
  })

  it('only attaches session when popover changes before tuiNewSession resolves', async () => {
    const pending = deferred<{ ok: boolean; id?: string }>()
    hostMocks.tuiNewSession.mockReturnValue(pending.promise)

    openPopover('workspace')
    const { container } = render(<SessionList />)

    triggerNewChat(container)

    act(() => {
      openPopover('capabilities')
    })

    await act(async () => {
      pending.resolve({ ok: true, id: 'srv-menu-late' })
      await pending.promise
    })

    expect(mockStore.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'attach-session',
        session: expect.objectContaining({ id: 'srv-menu-late' }),
      }),
    )
    expect(mockStore.dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'add-session' }),
    )
    expect(getHolographicUi().activePopover).toBe('capabilities')
  })
})
