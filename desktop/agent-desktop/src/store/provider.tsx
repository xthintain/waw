// DesktopProvider：把 reducer 状态、TUI host 事件与命令面接成一个 React 上下文。
import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import {
  configureTuiHost,
  connectTuiHost,
  isTuiHostConnected,
  probeTuiHost,
  restartTuiHost,
  subscribeTuiHost,
  tuiCancel,
  tuiFetchProjects,
  tuiFetchHistory,
  tuiFetchRunState,
  tuiFetchSessions,
  tuiNewSession,
  tuiPatchSessionMeta,
  tuiResume,
} from '../agent/tui-host-api'
import {
  closeScrimChat,
  dismissTopOverlay,
  getHolographicUi,
  openPopover,
} from '../agent/holographic-ui-store'
import { getPendingHitl } from '../agent/hitl-store'
import { getDialogRequest } from '../lib/dialog-request'
import { setHostStatus, whenHostReady } from '../agent/host-status'
import { recoverHost } from '../agent/host-recovery'
import { pushNotice } from '../lib/app-notice'
import { dispatchTuiAgentEvent } from '../agent/tui-feed-map'
import { applyHostRunState } from '../agent/tui-run-sync'
import type { TuiSessionRunState } from '../agent/tui-types'
import { hydrateTasks } from '../agent/task-store'
import {
  bootstrapHydratedProjects,
  configureTreeBootstrap,
  noteBootstrapRunEnded,
} from '../agent/tree-bootstrap'
import { configureTreeBranch, noteTreeRunEnded } from '../agent/tree-branch'

import { messagesFromTuiBlocks } from '../agent/tui-history'
import {
  setActiveSessionResolver,
  setSessionModelResolver,
  setSessionReasoningResolver,
  startTuiLlmSync,
  syncActiveModelToHost,
  syncActiveReasoningToHost,
} from '../agent/tui-llm-sync'

import {
  getSessionModel,
  hydrateSessionModelsFromHost,
  pruneSessionModels,
  setSessionModel,
} from '../llm/session-models'
import { getSessionReasoning } from '../llm/session-reasoning'
import { activateModel, getLlmHub, hydrateLlmHubFromHost } from '../llm/store'
import { buildCommands, isBareKey, matchesEvent } from '../command/registry'
import { isPaletteShortcut } from '../settings/keybindings'
import { emptySession } from '../fixtures'
import { hasRunningTool } from './session-mutations'

import { bootPlugins, setExtrasHost } from '../plugin/backend/boot'
import {
  getBackgroundImages,
  getPluginCommands,
  getPlugins,
  subscribePlugins,
} from '../plugin/registry'
import { BackgroundSelection } from '../plugin/types'

import { DialogKind, Project, Session } from '../types'

/** Blocks per transcript page; "载入更早" walks back one page at a time. */
import { getAppSettings, subscribeAppSettings } from '../settings/app-settings'
import { pruneRunMetaMap, writeRunMetaMap } from '../lib/run-meta-store'
import { anotherSessionRunning, BACKGROUND_KEY, HISTORY_PAGE, initialState } from './state'
import { reducer } from './reducer'
import { createDesktopApi, type DesktopApi } from './api'
import { contextStatsAction } from './context-stats'

const DesktopContext = createContext<DesktopApi | null>(null)

function isDesktopDemoMode(): boolean {
  const flag = (import.meta.env.VITE_DESKTOP_DEMO as string | undefined)?.trim()
  return flag === '1' || flag === 'true'
}

export function DesktopProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, initialState)
  const abortRef = useRef<AbortController | null>(null)
  const backgroundRef = useRef<BackgroundSelection | null>(null)
  const tuiLiveRef = useRef(false)
  const pendingBySessionRef = useRef(new Map<string, { id: string; name: string }[]>())
  const activeSessionRef = useRef(state.activeSessionId)
  /** Latest state for long-lived callbacks (event listeners, SSE status). */
  const stateRef = useRef(state)
  stateRef.current = state
  const activeSessionModelRef = useRef<string | null>(null)
  const bodyLoadAbortRef = useRef<AbortController | null>(null)
  /**
   * Conversations with a history warm-up in flight. One entry per id, so a
   * burst of scroll events tops up once instead of racing N page reads.
   */
  const prefetchRef = useRef(new Map<string, true>())
  const [olderBusySession, setOlderBusySession] = useState<string | null>(null)

  const plugins = useSyncExternalStore(subscribePlugins, getPlugins, getPlugins)
  // The keydown dispatcher reads this list, so an edited accelerator must
  // rebuild it; only the overrides are subscribed, not the whole appearance.
  const keybindings = useSyncExternalStore(
    subscribeAppSettings,
    () => getAppSettings().keybindings,
    () => getAppSettings().keybindings,
  )

  const session =
    state.sessions.find((item) => item.id === state.activeSessionId) ??
    state.sessions[0] ??
    emptySession(state.projects[0]?.id ?? 'default')
  const project = state.projects.find((item) => item.id === session.projectId)

  // Tree bootstrap and branch consumption are module stores outside React;
  // they read the latest state through this ref, so a long host call (mounting
  // Git history) still sees what the user did while it ran.
  useEffect(() => {
    configureTreeBootstrap({ dispatch, getState: () => stateRef.current })
    configureTreeBranch({ dispatch, getState: () => stateRef.current })
    return () => {
      configureTreeBootstrap(null)
      configureTreeBranch(null)
    }
  }, [dispatch])

  useEffect(() => {
    backgroundRef.current = state.background
    try {
      if (typeof localStorage === 'undefined') return
      if (state.background) {
        localStorage.setItem(BACKGROUND_KEY, JSON.stringify(state.background))
      } else {
        localStorage.removeItem(BACKGROUND_KEY)
      }
    } catch {
      // Storage full/unavailable: the choice still holds for this session.
    }
  }, [state.background])

  useEffect(() => {
    writeRunMetaMap(state.lastRunMetaBySession ?? {})
  }, [state.lastRunMetaBySession])

  useEffect(() => {
    activeSessionRef.current = state.activeSessionId
  }, [state.activeSessionId])

  /**
   * Restore the conversation's own model on switch.
   *
   * The host has a single active model, so the pointer must move with the
   * conversation. Skipped while a DIFFERENT session is running: that run owns
   * the host's model, and retargeting it from the sidebar would be a silent
   * mid-run model change.
   */
  const activeSessionModel = session.modelId
  useEffect(() => {
    activeSessionModelRef.current = activeSessionModel
    if (!activeSessionModel) return
    // The host holds ONE active model pointer, so a chat cannot retarget it
    // while any other conversation's turn is in flight. The right question is
    // "is someone else running?", not "is the host's global owner someone else".
    if (anotherSessionRunning(state, state.activeSessionId)) return
    if (getLlmHub().activeModelId === activeSessionModel) return
    void activateModel(activeSessionModel).then((result) => {
      if (result.ok) void syncActiveModelToHost()
    })
  }, [state.activeSessionId, state.runsBySession, activeSessionModel])

  /**
   * Restore the conversation's own reasoning effort on switch.
   *
   * The host holds one effort for the whole process, exactly like the model
   * pointer. Pushing it here keeps the next run on this conversation's tier
   * instead of inheriting whatever the last chat selected. Skipped while a
   * different conversation is running — that run owns the host's effort.
   */
  useEffect(() => {
    if (anotherSessionRunning(state, state.activeSessionId)) return
    void syncActiveReasoningToHost()
  }, [state.activeSessionId, state.runsBySession])

  /**
   * Migrate conversations created before per-conversation model bindings.
   *
   * They carry `modelId: null`, and a null binding is resolved through the
   * global pointer at render/run time — which is exactly why one selection used
   * to move every conversation. Pin them once to the model currently in force.
   */
  useEffect(() => {
    const fallback = getLlmHub().activeModelId
    if (!fallback) return
    for (const item of state.sessions) {
      if (item.modelId) continue
      setSessionModel(item.id, fallback)
      dispatch({ type: 'session-model', sessionId: item.id, modelId: fallback })
    }
  }, [state.sessions, dispatch])

  // Persist finished-run avg tok/s into meta.sqlite, per conversation. A run
  // can end while the user is looking elsewhere, and two conversations can be
  // in flight, so this watches the map rather than a single owner.
  const finishedRunsRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    const nowRunning = new Set(Object.keys(state.runsBySession))
    const finished: string[] = []
    for (const id of finishedRunsRef.current) {
      if (!nowRunning.has(id)) finished.push(id)
    }
    finishedRunsRef.current = nowRunning
    for (const ownerId of finished) {
      const owner = state.sessions.find((item) => item.id === ownerId)
      if (!owner || owner.avgTokPerSec == null) continue
      void tuiPatchSessionMeta(owner.id, { avgTokPerSec: owner.avgTokPerSec })
    }
  }, [state.runsBySession, state.sessions])

  useEffect(() => {
    setExtrasHost({
      getBackground: () => backgroundRef.current,
      setBackground: (background) => {
        // Synchronous, so a plugin that calls current() right after set()
        // (apply → read scrim, command.enabled()) sees the new value rather
        // than the previous frame's.
        backgroundRef.current = background
        dispatch({ type: 'background', background })
      },
    })
    // Wait for the host before resolving the plugin source: doing it first
    // loads bundled plugins only, and drop-ins stay invisible until a reload.
    // Demo mode has no host to wait for; browser-only mode gives up after 10s.
    const wait = isDesktopDemoMode() ? Promise.resolve(false) : whenHostReady(10_000)
    void wait
      .then(() => bootPlugins())
      .catch((err) => {
        pushNotice(
          'plugins',
          `插件加载失败：${err instanceof Error ? err.message : String(err)}。可在设置 → 插件里重试。`,
        )
      })
  }, [])

  useEffect(() => {
    const onProject = (event: Event) => {
      const project = (event as CustomEvent<Project>).detail
      if (!project?.id || !project.name || project.kind !== 'remote') return
      const modelId = getLlmHub().activeModelId
      const created = emptySession(project.id, '新会话', undefined, modelId)
      setSessionModel(created.id, modelId)
      dispatch({ type: 'add-project', project, session: created })
    }
    const onDialog = (event: Event) => {
      const detail = (event as CustomEvent<{ dialog?: DialogKind | 'tasks' }>).detail
      if (!detail?.dialog) return
      // The task panel stopped being a dialog; keep the old event working for
      // plugins that still send `{ dialog: 'tasks' }`.
      if (detail.dialog === 'tasks') {
        if (stateRef.current.mode === 'standard') openPopover('tasks')
        dispatch({ type: 'side-pane', open: true })
        return
      }
      dispatch({ type: 'dialog', dialog: detail.dialog })
    }
    window.addEventListener('waw-desktop-project', onProject)
    window.addEventListener('waw-desktop-dialog', onDialog)
    return () => {
      window.removeEventListener('waw-desktop-project', onProject)
      window.removeEventListener('waw-desktop-dialog', onDialog)
    }
  }, [])

  useEffect(() => {
    let unsubTui = () => {}
    let stopSync = () => {}
    let cancelled = false
    let recoveryRunning = false

    /**
     * The stream can drop long after boot. EventSource retries on its own, but
     * a dead host has nothing to reconnect to. `recoverHost` keeps probing and
     * asking the shell until the stream is back — a status edge can be missed
     * (a drop during a restart fires it while the host is still alive), so a
     * single timer must not be the only watcher.
     */
    const startRecovery = () => {
      if (recoveryRunning || cancelled) return
      recoveryRunning = true
      void recoverHost({
        probe: probeTuiHost,
        restart: restartTuiHost,
        isDone: () => cancelled || isTuiHostConnected(),
        onStatus: (status) => setHostStatus(status),
        onLost: () => {
          // Everything the dead process was running is gone. Until now those
          // cards kept the "Running" they had when the host disappeared.
          dispatch({ type: 'host-lost' })
          pendingBySessionRef.current.clear()
        },
        onUp: () => connectTuiHost(),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      }).finally(() => {
        recoveryRunning = false
      })
    }

    void (async () => {
      if (isDesktopDemoMode()) {
        setHostStatus({ phase: 'connected' })
        return
      }

      // Runtime = TUI host. Model catalog stays in this browser.
      await configureTuiHost()
      setHostStatus({ phase: 'starting' })
      let attempt = 0
      // The shell spawns the host in the background now, so the first probes
      // legitimately fail while tsx boots. Keep trying instead of painting an
      // app that will never hydrate.
      while (!cancelled) {
        attempt += 1
        // The first attempt is "connecting"; after a failure the banner keeps
        // saying what is wrong instead of flashing back to "connecting".
        if (attempt === 1) setHostStatus({ phase: 'starting', attempt })
        if (await probeTuiHost()) break
        if (cancelled) return
        setHostStatus({
          phase: 'unavailable',
          attempt,
          message: 'TUI 宿主未响应，正在重试',
        })
        // Two misses is not a blip. Ask the shell to restart it; in browser
        // mode this is a no-op (it returns false) and the loop keeps watching.
        if (attempt === 2 || attempt % 6 === 0) {
          if (await restartTuiHost()) {
            setHostStatus({ phase: 'restarting', attempt, message: '已请求外壳重启宿主' })
          }
          if (cancelled) return
          // A restart needs time to boot; a 400ms retry would only stack
          // requests on a host that is not listening yet.
          await new Promise((resolve) => setTimeout(resolve, 3_000))
          continue
        }
        await new Promise((resolve) => setTimeout(resolve, Math.min(4_000, 400 * attempt)))
      }
      if (cancelled) return
      setHostStatus({ phase: 'connected', attempt, message: undefined })

      // The catalog and per-session model bindings are durable on the host now;
      // adopt them before the stream starts so restored runs resolve the same
      // model the user picked (localStorage remains the browser-mode cache).
      await Promise.all([hydrateLlmHubFromHost(), hydrateSessionModelsFromHost()])
      if (cancelled) return

      tuiLiveRef.current = true
      // Re-push SSH key passphrase after host (re)connect — bridge memory is process-local.
      void import('../settings/ssh-remote').then(({ getSshPassphrase }) => {
        const pass = getSshPassphrase()
        if (!pass) return
        return import('../shell/ssh-discover').then(({ syncSshPassphrase }) =>
          syncSshPassphrase(pass),
        )
      })
      setSessionModelResolver(() => activeSessionModelRef.current)
      setSessionReasoningResolver(() => {
        const id = activeSessionRef.current
        return id ? getSessionReasoning(id) : null
      })
      // `/reasoning` is session-scoped on the host: the sync must name the
      // conversation it is for, never whichever one the host last ran.
      setActiveSessionResolver(() => activeSessionRef.current)
      stopSync = startTuiLlmSync()
      /**
       * The web agent's `sync`, over HTTP.
       *
       * A stream that just (re)opened carries no history: a shell that was
       * restarted while a run was in flight would otherwise draw the stored
       * transcript — which says `running` — and never hear another word about
       * it. The host's current answer is the only authority on whether that
       * turn is live, dead, or parked on a question.
       */
      // Remember sessions that were mid-run when the stream dropped: `onStatus(false)`
      // clears `runsBySession` immediately so the UI does not stay stuck spinning,
      // which previously caused a subsequent `host_restarted` to see zero owners
      // and skip settling tools / reloading bodies.
      const disconnectedRunOwners = new Set<string>()
      const syncHostRun = (id: string) => {
        if (!id) return
        void tuiFetchRunState(id).then((run) => {
          // `undefined` = the host could not be asked; never settle on silence.
          if (run === undefined) return
          const session = stateRef.current.sessions.find((item) => item.id === id)
          const hasStaleLocalRun =
            Boolean(stateRef.current.runsBySession[id]) ||
            Boolean(session && (hasRunningTool(session) || session.slot?.running))
          // Nothing unfinished in the host and nothing claimed/running here: no work.
          if (run === null && !hasStaleLocalRun) return
          const buckets = pendingBySessionRef.current
          if (!buckets.has(id)) buckets.set(id, [])
          applyHostRunState(
            run,
            id,
            dispatch,
            { sessionId: id, pendingTools: buckets.get(id)!, pendingBySession: buckets },
            // A live run means the host holds the conversation, so an answer
            // has somewhere to land. A stored one may not be adopted yet — its
            // question is opened by the body load, whose `/resume` adopts it.
            { reask: Boolean(run?.live) },
          )
        })
      }
      unsubTui = subscribeTuiHost({
        onEvent: (event) => {
          const buckets = pendingBySessionRef.current
          const active = activeSessionRef.current
          if (!buckets.has(active)) buckets.set(active, [])
          dispatchTuiAgentEvent(event, dispatch, {
            sessionId: active,
            pendingTools: buckets.get(active)!,
            pendingBySession: buckets,
            takeDisconnectedRunSessions: () => {
              const ids = [...disconnectedRunOwners]
              disconnectedRunOwners.clear()
              return ids
            },
          })
          // Both waits key off a settled run: the tree bootstrap that answered
          // "busy" retries once, and a finished repair run retries the mount.
          // Dispatched first, so `runsBySession` already reflects the end.
          if (
            event.sessionId &&
            (event.type === 'run_ended' || event.type === 'interrupted' || event.type === 'error')
          ) {
            disconnectedRunOwners.delete(event.sessionId)
            noteBootstrapRunEnded(event.sessionId)
            noteTreeRunEnded(event.sessionId)
          }
        },
        onStatus: (connected) => {
          if (connected) {
            setHostStatus({ phase: 'connected', message: undefined })
            // A reconnect may have skipped the connect-time snapshot (the host
            // restarted, or the stream re-opened after a drop): ask once more
            // so running work is on screen before its next state change.
            void hydrateTasks(activeSessionRef.current)
            syncHostRun(activeSessionRef.current)
            return
          }
          setHostStatus({ phase: 'unavailable', message: '与 TUI 宿主的连接已断开，正在重连' })
          startRecovery()
          // The host went away: no conversation's run survives it. Record who
          // owned a run so a fast `host_restarted` still reloads their bodies.
          for (const id of Object.keys(stateRef.current.runsBySession)) {
            disconnectedRunOwners.add(id)
            dispatch({ type: 'running', running: false, sessionId: id })
            dispatch({ type: 'run-phase', phase: null, sessionId: id })
          }
        },
      })
      // Connect only once the listener is attached: the host answers a new
      // connection with its state snapshot (plans, goals, reports) exactly
      // once, and those frames are otherwise handed to nobody.
      connectTuiHost()

      // Hydrate sidebar from meta.sqlite only (no JSONL bodies).
      try {
        const [metaProjects, metaSessions] = await Promise.all([
          tuiFetchProjects(),
          tuiFetchSessions(),
        ])
        if (cancelled) return
        if (metaSessions.length === 0 && metaProjects.length === 0) return

        const projects: Project[] =
          metaProjects.length > 0
            ? metaProjects.map((p) => ({
                id: p.id,
                name: p.name,
                kind: p.kind,
                location: p.location,
                pinned: p.pinned,
                archived: p.archived,
                createdAt: p.createdAt,
              }))
            : state.projects

        const fallbackProjectId = projects[0]?.id ?? 'default'
        const now = Date.now()
        // A conversation with no stored binding still needs its own model. Pin
        // the one it is implicitly using now, so a later switch elsewhere does
        // not drag it along through the global pointer.
        const defaultModelId = getLlmHub().activeModelId
        const sessions: Session[] = metaSessions.map((row) => ({
          ...emptySession(row.projectId || fallbackProjectId, row.title || '会话'),
          id: row.id,
          createdAt: row.createdAt || now,
          updatedAt: row.updatedAt || now,
          pinned: Boolean(row.pinned),
          archived: Boolean(row.archived),
          modelId: getSessionModel(row.id) ?? defaultModelId,
          avgTokPerSec:
            typeof row.avgTokPerSec === 'number' && Number.isFinite(row.avgTokPerSec)
              ? row.avgTokPerSec
              : null,
          messages: [],
          bodyLoaded: false,
        }))

        if (sessions.length === 0) return
        for (const session of sessions) {
          if (session.modelId) setSessionModel(session.id, session.modelId)
        }
        pruneSessionModels(sessions.map((s) => s.id))
        const validIds = sessions.map((s) => s.id)
        const currentActive = stateRef.current.sessions.find(
          (s) => s.id === stateRef.current.activeSessionId,
        )
        if (
          currentActive &&
          (currentActive.messages.length > 0 || currentActive.draft.trim().length > 0) &&
          !validIds.includes(currentActive.id)
        ) {
          validIds.push(currentActive.id)
        }
        writeRunMetaMap(pruneRunMetaMap(stateRef.current.lastRunMetaBySession ?? {}, validIds))

        const preferred = sessions.find((s) => !s.archived) ?? sessions[0]
        // Keep project cards collapsed by default — only the user's prefs expand them.
        dispatch({
          type: 'hydrate',
          projects,
          sessions,
          activeSessionId: preferred.id,
        })
        // Projects already marked `tree` get their idempotent mount check and,
        // when they have no snapshot yet, the first one. Delayed and serial so
        // the sidebar paints first.
        bootstrapHydratedProjects(projects)
      } catch {
        /* keep fixtures */
      }
    })()

    return () => {
      // The recovery loop reads `cancelled` on every tick; its pending timer is
      // harmless and dies with the provider.
      cancelled = true
      unsubTui()
      stopSync()
      setSessionModelResolver(null)
      setSessionReasoningResolver(null)
      setActiveSessionResolver(null)
    }
  }, [])

  // Background tasks belong to a conversation and outlive the socket. Opening
  // one pulls its rows, so the strip is right even when nothing has changed
  // since the event stream connected.
  useEffect(() => {
    if (!tuiLiveRef.current) return
    void hydrateTasks(state.activeSessionId)
  }, [state.activeSessionId])

  // Lazy-load JSONL body only when the user views a session (cancelled by send).
  const activeBodyLoaded = session.bodyLoaded
  useEffect(() => {
    if (!tuiLiveRef.current) return
    if (activeBodyLoaded) return
    const id = state.activeSessionId
    // While a run is in flight the conversation loader must NOT adopt: POST
    // /resume flips the host's active session (feed.session → activeId) under
    // the running turn. The stored transcript is still readable — /sessions/
    // history is a pure disk read — and /run re-adopts via hasSession before
    // the next run, so peeking at another conversation loses nothing.
    // Adopting via /resume flips the host's active session, which would swap
    // the conversation under any in-flight turn — not only this one's.
    const peekOnly = Object.keys(state.runsBySession).length > 0
    bodyLoadAbortRef.current?.abort()
    const ac = new AbortController()
    bodyLoadAbortRef.current = ac
    void (async () => {
      let fallback: Session['messages'] = []
      let run: TuiSessionRunState | null = null
      if (!peekOnly) {
        const loaded = await tuiResume(id)
        if (ac.signal.aborted) return
        if (!loaded.ok || !loaded.blocks) {
          dispatch({ type: 'replace-messages', sessionId: id, messages: [] })
          return
        }
        fallback = messagesFromTuiBlocks(loaded.blocks)
        // The host computed this conversation's context fill while loading it.
        // Dropping it made the meter fall back to whatever the stream last said
        // about the conversation the HOST held active — after a host restart a
        // different, empty chat's fill, shown under this one until it ran a turn.
        const statsAction = contextStatsAction(id, loaded.contextStats)
        if (statsAction) dispatch(statsAction)
        // The stream only reports changes, so opening a body says nothing about
        // a turn that is still in flight (or parked on a question). The host
        // answers both questions in this same response — the web agent's
        // `sync` — and the client must agree with it. `/resume` adopted the
        // conversation, so an answer to a re-asked question has somewhere to
        // land.
        run = loaded.run ?? null
      }
      // Open on the tail page and let the transcript ask for older blocks.
      const page = await tuiFetchHistory(id, { limit: HISTORY_PAGE })
      if (ac.signal.aborted) return
      if (page && page.blocks.length > 0) {
        dispatch({
          type: 'history-page',
          sessionId: id,
          prepend: false,
          messages: messagesFromTuiBlocks(page.blocks),
          start: page.start,
          hasMore: page.hasMore,
        })
      } else {
        dispatch({ type: 'replace-messages', sessionId: id, messages: fallback })
      }
      // Reconcile only AFTER the transcript landed. `running` changes the
      // `runsBySession` identity this effect depends on, so dispatching it with
      // the page fetch still in flight would abort that fetch, re-run the
      // effect and loop.
      //
      // When a run was already claimed locally (`peekOnly`), the body load
      // skipped `/resume` — but the claim came from the event stream, which is
      // no proof the run is still alive. Ask the host; settle on its answer.
      const reconcile: TuiSessionRunState | null | undefined = run
        ? run
        : peekOnly
          ? await tuiFetchRunState(id)
          : null
      if (ac.signal.aborted) return
      // `undefined` = the host could not be asked; a quiet `null` needs nothing
      // done — the transcript it just gave us is the truth.
      if (!reconcile) return
      const buckets = pendingBySessionRef.current
      if (!buckets.has(id)) buckets.set(id, [])
      applyHostRunState(
        reconcile,
        id,
        dispatch,
        { sessionId: id, pendingTools: buckets.get(id)!, pendingBySession: buckets },
        // `/resume` just adopted the conversation, so even a stored question is
        // answerable (`respond` continues from the tool result). A run fetched
        // for a locally-claimed body is only answerable while it is live.
        { reask: Boolean(run) || reconcile.live },
      )
    })()
    return () => {
      ac.abort()
    }
  }, [state.activeSessionId, activeBodyLoaded, state.runsBySession])

  const images = useMemo(() => getBackgroundImages(plugins), [plugins])

  const cancel = useCallback(
    (sessionId?: string) => {
      abortRef.current?.abort()
      // Which conversation to stop. A caller that renders a stop button must name
      // its own session: `state.runningSessionId` is only a compatibility view of
      // the chat that last STARTED a turn, and switching chats never moves it —
      // so trusting it made one chat's pause kill another chat's run.
      const current = stateRef.current
      const activeId = activeSessionRef.current
      const target =
        sessionId ??
        (current.runsBySession[activeId] ? activeId : current.runningSessionId) ??
        activeId
      // MUST name the conversation: an unscoped /cancel stops the host's ACTIVE
      // session, which may be a different project's running turn.
      if (tuiLiveRef.current) void tuiCancel(target)
      dispatch({ type: 'thinking-finish', sessionId: target })
      dispatch({ type: 'running', running: false, sessionId: target })
      dispatch({ type: 'settle-slot', sessionId: target })
      dispatch({ type: 'run-phase', phase: null, sessionId: target })
    },
    [dispatch],
  )

  const newSession = useCallback(() => {
    const modelId = getLlmHub().activeModelId
    if (!tuiLiveRef.current) {
      const created = emptySession(session.projectId, '新会话', undefined, modelId)
      setSessionModel(created.id, modelId)
      dispatch({ type: 'add-session', session: created })
      return
    }
    const projectId = session.projectId
    void tuiNewSession({ projectId, title: '新会话' }).then((created) => {
      if (created.id) void tuiPatchSessionMeta(created.id, { projectId, title: '新会话' })
      const local = emptySession(projectId, '新会话', created.id, modelId)
      setSessionModel(local.id, modelId)
      dispatch({ type: 'add-session', session: local })
    })
  }, [dispatch, session.projectId])

  const commands = useMemo(
    () =>
      buildCommands(
        {
          mode: state.mode,
          dialog: state.dialog,
          sidePaneOpen: state.sidePaneOpen,
          running: Boolean(state.runsBySession[session.id]),
          session,
          project: state.projects.find((item) => item.id === session.projectId) ?? null,
          background: state.background,
          images,
          dispatch,
          abort: cancel,
          newSession,
        },
        getPluginCommands(plugins),
        keybindings,
      ),
    [
      plugins,
      keybindings,
      images,
      state.mode,
      state.dialog,
      state.sidePaneOpen,
      state.runsBySession,
      state.background,
      session,
      state.projects,
      cancel,
      newSession,
    ],
  )

  // Native tray menu (src-tauri/src/lib.rs) drives the same actions as the
  // in-app shortcuts. In a plain browser there is no Tauri runtime, so the
  // listener setup is best-effort.
  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | undefined
    void (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event')
        const [offNew, offSettings] = await Promise.all([
          listen('tray:new-session', () => newSession()),
          listen('tray:settings', () => openPopover('brand')),
        ])
        if (disposed) {
          offNew()
          offSettings()
        } else {
          unlisten = () => {
            offNew()
            offSettings()
          }
        }
      } catch {
        /* no Tauri runtime */
      }
    })()
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [dispatch, newSession])

  useEffect(() => {
    if (state.mode !== 'focus') closeScrimChat()
  }, [state.mode])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // IME composition: don't steal keys / confirm candidates as app shortcuts.
      if (event.isComposing || event.keyCode === 229) return

      if (event.key === 'Escape') {
        // Top-most HITL approvals and confirm/prompt dialogs own Escape.
        if (getPendingHitl() !== null || getDialogRequest() !== null) return
        if (state.palette) {
          event.preventDefault()
          dispatch({ type: 'palette', open: false })
          return
        }
        if (state.dialog) {
          event.preventDefault()
          dispatch({ type: 'dialog', dialog: null })
          return
        }
        // Guard against any stale scrim state outside focus mode before dismissing visible layers.
        if (stateRef.current.mode !== 'focus' && getHolographicUi().scrimOpen) {
          closeScrimChat()
        }
        const huiBefore = getHolographicUi()
        const closingTasksPopover =
          huiBefore.pluginSettingsId === null &&
          huiBefore.activeWorkshop === null &&
          huiBefore.activePopover === 'tasks'
        if (dismissTopOverlay()) {
          if (closingTasksPopover && stateRef.current.sidePaneOpen) {
            dispatch({ type: 'side-pane', open: false })
          }
          event.preventDefault()
          return
        }
        if (stateRef.current.mode === 'standard' && stateRef.current.sidePaneOpen) {
          event.preventDefault()
          dispatch({ type: 'side-pane', open: false })
          return
        }
      }
      if (isPaletteShortcut(event)) {
        event.preventDefault()
        dispatch({ type: 'palette', open: !state.palette })
        return
      }

      const target = event.target
      const typing =
        (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) &&
        event.key !== 'Escape'
      for (const command of commands) {
        if (!command.keys || !command.enabled || command.conflictWith) continue
        if (state.palette && isBareKey(command.keys)) continue
        if (typing && isBareKey(command.keys)) continue
        if (!matchesEvent(event, command.keys)) continue
        event.preventDefault()
        command.run()
        return
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [commands, state.palette, state.dialog])

  const api = useMemo<DesktopApi>(
    () =>
      createDesktopApi({
        state,
        dispatch,
        session,
        project,
        commands,
        plugins,
        images,
        cancel,
        olderBusySession,
        setOlderBusySession,
        stateRef,
        activeSessionRef,
        bodyLoadAbortRef,
        pendingBySessionRef,
        prefetchRef,
        tuiLiveRef,
        abortRef,
      }),
    // Refs and setters are stable; the rest is what a handler may read.
    [state, session, project, commands, plugins, images, cancel, olderBusySession],
  )

  return <DesktopContext.Provider value={api}>{children}</DesktopContext.Provider>
}

export function useDesktop(): DesktopApi {
  const api = useContext(DesktopContext)
  if (!api) throw new Error('DesktopProvider missing')
  return api
}
