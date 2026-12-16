// 桌面壳的对外动作面：把 provider 的 state/refs 绑成一套可调用 API。
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { SessionGoal, SessionPlan } from '@waw/shared-types'
import {
  getTuiHostBase,
  tuiCancel,
  tuiCompact,
  tuiFetchHistory,
  tuiFetchPluginFiles,
  tuiFetchPlugins,
  tuiFetchSessions,
  tuiGoalControl,
  tuiGoalSet,
  tuiNewSession,
  tuiPatchSessionMeta,
  tuiPlanCreate,
  tuiPlanStatus,
  tuiRegenerate,
  tuiResume,
  tuiResumePeek,
  tuiCreateParallel,
  tuiQueue,
  tuiRun,
  tuiSetWorkspace,
  tuiUploadAttachment,
} from '../agent/tui-host-api'
import type { TuiContextStats } from '../agent/tui-types'
import { messagesFromTuiBlocks } from '../agent/tui-history'
import { applyHostRunState } from '../agent/tui-run-sync'
import {
  reasoningForSession,
  runTargetFor,
  syncActiveModelToHost,
  syncActiveReasoningToHost,
} from '../agent/tui-llm-sync'
import { toReasoningEffort } from '../llm/reasoning'
import { rebaseSessionModel } from '../llm/session-models'
import { rebaseSessionReasoning, setSessionReasoning } from '../llm/session-reasoning'
import { activateModel, getLlmHub } from '../llm/store'
import type { ResolvedCommand } from '../command/registry'
import { emptySession, stepsForDraft } from '../fixtures'
import { playSteps } from '../play'
import { dispatchSlash } from '../slash/dispatch'
import { formatGoalStatusMessage, readGoal } from '../slash/goal-store'
import { attachErrorMessage } from '../lib/attach-error'
import { localNotice } from '../lib/notice-state'
import { errorNotice, warnNotice, type LocalNoticeInput } from './local-notice'
import { workspaceBindingPlan } from '../lib/workspace-binding'
import { hostSlashResources } from '../slash/live-resources'
import { parseInvocation } from '../slash/parse'
import { formatPlanStatusMessage, readPlan } from '../slash/plan-store'
import { dispatchTuiSlash, TUI_SLASH_COMMANDS } from '../slash/tui-commands'
import { runWorkflowSlashAction } from '../slash/workflow-action'
import { findPluginSlash } from '../plugin/registry'
import type { RegisteredBackground } from '../plugin/registry'
import type { DesktopPlugin } from '../plugin/types'
import type { AppState, MessageAttachment, Mode, Project, Session, Step } from '../types'
import type { Action } from './actions'
import { HISTORY_PAGE, HISTORY_PREWARM_PAGES, sessionOwnsRun } from './state'
import { contextStatsAction } from './context-stats'

export type DesktopApi = {
  state: AppState
  dispatch: Dispatch<Action>
  setMode: (mode: Mode) => void
  send: (text?: string) => void
  /**
   * Start a turn the host asked for rather than the person (the prompt behind a
   * goal capsule's 恢复/同意并开始). Sent through the ordinary `/run` path so the
   * conversation owns the requestId — a run started inside the host itself has
   * no local claim, and its blocks reach the transcript a second time.
   */
  startHostTurn: (sessionId: string, prompt: string, display: string) => void
  /** Hold this text until the current run ends (host action queue). */
  queue: (text?: string) => void
  /** Run this text as a parallel child of the active conversation. */
  sendParallel: (text?: string) => Promise<{ ok: boolean; message?: string }>
  cancel: (sessionId?: string) => void
  /** Re-run the last user turn (web's "重新生成这一轮"). */
  regenerate: () => void
  /** Warm the pages before the transcript's current start (default: 3). */
  prefetchOlder: (sessionId: string, pages?: number) => void
  loadingOlder: boolean
  /** Stage one file for the active conversation; uploads to the host first. */
  attachFile: (file: File) => Promise<{ ok: boolean; message?: string }>
  detachAttachment: (id: string) => void
  session: Session
  project: Project | undefined
  commands: ResolvedCommand[]
  plugins: DesktopPlugin[]
  images: RegisteredBackground[]
}

/** Everything the handlers close over; refs stay by reference so writes are shared. */
export interface DesktopApiDeps {
  state: AppState
  dispatch: Dispatch<Action>
  session: Session
  project: Project | undefined
  commands: ResolvedCommand[]
  plugins: DesktopPlugin[]
  images: RegisteredBackground[]
  cancel: (sessionId?: string) => void
  olderBusySession: string | null
  setOlderBusySession: Dispatch<SetStateAction<string | null>>
  stateRef: MutableRefObject<AppState>
  activeSessionRef: MutableRefObject<string>
  bodyLoadAbortRef: MutableRefObject<AbortController | null>
  pendingBySessionRef: MutableRefObject<Map<string, { id: string; name: string }[]>>
  prefetchRef: MutableRefObject<Map<string, true>>
  tuiLiveRef: MutableRefObject<boolean>
  abortRef: MutableRefObject<AbortController | null>
}

export function createDesktopApi(deps: DesktopApiDeps): DesktopApi {
  const {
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
  } = deps

  const startDemo = (sessionId: string, steps: Step[]) => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    dispatch({ type: 'running', running: true, sessionId })
    dispatch({ type: 'draft', sessionId, draft: '' })
    void playSteps(sessionId, steps, dispatch, controller.signal).finally(() => {
      if (abortRef.current !== controller) return
      dispatch({ type: 'running', running: false, sessionId })
      dispatch({ type: 'settle-slot', sessionId })
    })
  }

  /**
   * Point the host at the project THIS conversation belongs to.
   *
   * Every path that starts a run goes through here: the host keeps bindings in
   * memory, so a restarted host (or a conversation opened before any run) has
   * none, and a turn started without one would run in the host's start
   * directory — another project.
   */
  const bindWorkspace = async (
    liveId: string,
    sourceId: string,
  ): Promise<{ ok: true } | { ok: false; message: string }> => {
    const plan = workspaceBindingPlan(state.sessions, state.projects, liveId, sourceId)
    // An unknown session/project is not the default project: clearing here would
    // silently drop a remote binding and send the turn to the host's own cwd.
    if (plan.action === 'keep') return { ok: true }
    // The project's own location is the conversation's root — local projects
    // included. The default project has none: "whatever the host is configured
    // for", which clears this conversation's binding.
    if (plan.action === 'clear') {
      await tuiSetWorkspace(liveId, null)
      return { ok: true }
    }
    const location = plan.location
    const result = await tuiSetWorkspace(liveId, location)
    if (result.ok) return { ok: true }
    // The directory is gone or unreachable. Clear the binding (running in the
    // host's cwd is bad, but running in a *third* project's root is worse) and
    // refuse the turn: silently sending it somewhere else is not recoverable
    // from the transcript.
    await tuiSetWorkspace(liveId, null)
    return {
      ok: false,
      message: result.message
        ? `无法绑定工作区 ${location}：${result.message}`
        : `无法绑定工作区 ${location}（目录不存在或不可访问）`,
    }
  }

  const startTui = (
    sessionId: string,
    text: string,
    attachments: MessageAttachment[] = [],
    /** What the transcript shows when `text` is a program expansion. */
    display?: string,
  ) => {
    // 取消迟到的 resume，避免覆盖本轮气泡
    bodyLoadAbortRef.current?.abort()
    dispatch({ type: 'running', running: true, sessionId })
    dispatch({ type: 'run-phase', phase: '生成中', sessionId })
    dispatch({ type: 'draft', sessionId, draft: '' })
    dispatch({
      type: 'user',
      sessionId,
      id: crypto.randomUUID(),
      text: display ?? text,
      attachments,
    })
    dispatch({ type: 'attachments-clear', sessionId })
    dispatch({ type: 'assistant', sessionId, id: crypto.randomUUID() })
    pendingBySessionRef.current.set(sessionId, [])
    void (async () => {
      let liveId = sessionId
      // A stale run for THIS conversation (host restart, lost run_ended)
      // would make the host refuse a second run on it. Scoped to this chat:
      // an unscoped cancel would kill whichever session the host holds active
      // — another project's in-flight turn.
      await tuiCancel(sessionId)
      // Align the host's view of this conversation WITHOUT making it the
      // host's active session: `POST /run` already adopts an unopened session
      // through `hasSession`, and an unconditional `/resume` here would flip
      // `activeId` — swapping the host's active conversation out from under a
      // turn running in another project. Peek the stored transcript instead
      // (disk-only) when this chat has never been opened here.
      const existing = state.sessions.find((item) => item.id === sessionId)
      const resumed: {
        ok: boolean
        contextStats: TuiContextStats | null
      } = existing?.bodyLoaded ? { ok: true, contextStats: null } : await tuiResumePeek(sessionId)
      const peekedStats = contextStatsAction(sessionId, resumed.contextStats)
      if (peekedStats) dispatch(peekedStats)
      if (!resumed.ok) {
        const projectId =
          state.sessions.find((item) => item.id === sessionId)?.projectId ?? session.projectId
        const created = await tuiNewSession({ projectId })
        if (created.id) {
          void tuiPatchSessionMeta(created.id, { projectId })
          if (created.id !== sessionId) {
            dispatch({ type: 'rebase-session-id', fromId: sessionId, toId: created.id })
            rebaseSessionModel(sessionId, created.id)
            rebaseSessionReasoning(sessionId, created.id)
            liveId = created.id
            activeSessionRef.current = created.id
          }
        }
      }
      // The host learns a conversation's project from this turn, not from the
      // sidebar. A chat created in the desktop (a fresh one at boot included)
      // has no host row yet, and `/run` creates it — with 默认项目 unless told
      // otherwise. Settle the project FIRST: a turn whose project is not stored
      // loses its workspace binding on the next start, and the conversation
      // quietly switches to the host's own directory.
      const projectId =
        state.sessions.find((item) => item.id === liveId)?.projectId ??
        state.sessions.find((item) => item.id === sessionId)?.projectId ??
        session.projectId
      if (projectId) void tuiPatchSessionMeta(liveId, { projectId })

      const boundWorkspace = await bindWorkspace(liveId, sessionId)
      if (!boundWorkspace.ok) {
        dispatch({ type: 'running', running: false, sessionId: liveId })
        dispatch({ type: 'run-phase', phase: null, sessionId: liveId })
        appendLocalNotice(liveId, {
          severity: 'warn',
          title: `${boundWorkspace.message}。本轮未发送`,
          data: { error: boundWorkspace.message, reason: boundWorkspace.message },
        })
        return
      }
      // The conversation's model must reach the host before the run starts:
      // the automatic push is fire-and-forget and would race the request.
      const boundModel =
        state.sessions.find((item) => item.id === liveId)?.modelId ??
        state.sessions.find((item) => item.id === sessionId)?.modelId ??
        null
      if (boundModel && getLlmHub().activeModelId !== boundModel) {
        await activateModel(boundModel)
      }
      await syncActiveModelToHost()
      // Same for reasoning: the host applies it per conversation, so it must be
      // this conversation's before the request leaves. Target `liveId`
      // explicitly — the user may have switched chats while resume was in flight.
      await syncActiveReasoningToHost(reasoningForSession(liveId), liveId)
      // The run names its own model and endpoint. `/llm` is shared by every
      // connected window, so a push can be overwritten between here and the
      // request; the payload cannot.
      const target = runTargetFor(liveId)
      const ran = await tuiRun(
        text,
        attachments.map((item) => item.id).filter(Boolean),
        liveId,
        target,
        display,
      )
      if (ran.id && ran.id !== liveId) {
        dispatch({ type: 'rebase-session-id', fromId: liveId, toId: ran.id })
        rebaseSessionModel(liveId, ran.id)
        rebaseSessionReasoning(liveId, ran.id)
        liveId = ran.id
        activeSessionRef.current = ran.id
      }
      if (!ran.ok) {
        dispatch({ type: 'running', running: false, sessionId: liveId })
        dispatch({ type: 'run-phase', phase: null, sessionId: liveId })
        appendLocalNotice(liveId, {
          severity: ran.busy ? 'warn' : 'error',
          title: ran.busy ? '该会话还有上一轮在运行，消息未发送' : 'TUI host 未响应',
          data: ran.busy
            ? { error: '该会话还有上一轮在运行，消息未发送', reason: '上一轮仍在运行' }
            : {
                error: '请确认 `pnpm --filter @waw/tui host` 已启动',
                reason: 'TUI host 未响应',
              },
        })
      }
    })().catch((err) => {
      // Anything thrown between the optimistic bubbles and the run (a model
      // sync, a host that answers oddly) used to leave the chat "生成中" for
      // good, because nothing settled it.
      dispatch({ type: 'running', running: false, sessionId })
      dispatch({ type: 'run-phase', phase: null, sessionId })
      const message = err instanceof Error ? err.message : String(err)
      appendLocalNotice(sessionId, {
        severity: 'error',
        title: `发送失败：${message}`,
        data: { error: message, reason: '发送失败' },
      })
    })
  }

  const replyLocal = (sessionId: string, userText: string, message: string) => {
    dispatch({ type: 'draft', sessionId, draft: '' })
    dispatch({ type: 'user', sessionId, id: crypto.randomUUID(), text: userText })
    dispatch({ type: 'assistant', sessionId, id: crypto.randomUUID() })
    dispatch({ type: 'assistant-text', sessionId, text: message })
  }

  const appendLocalNotice = (sessionId: string, input: LocalNoticeInput) => {
    dispatch({ type: 'notice-upsert', sessionId, notice: localNotice(input) })
  }

  const replyNotice = (sessionId: string, userText: string, input: LocalNoticeInput) => {
    dispatch({ type: 'draft', sessionId, draft: '' })
    dispatch({ type: 'user', sessionId, id: crypto.randomUUID(), text: userText })
    appendLocalNotice(sessionId, { ...input, kind: input.kind ?? 'local' })
  }

  /**
   * `/btw` — a temporary conversation beside the current turn.
   *
   * The host runs conversations concurrently, so the question gets its own
   * child session (`mode=aside`): it starts NOW instead of being refused while
   * this chat is busy, queued behind its run, or answered in this chat's
   * context. The child is hidden from the sidebar, never injects its answer
   * into the main model context, and reports back as a card in the transcript.
   */
  const startAsideTurn = (sessionId: string, prompt: string, echo: string, title: string) => {
    dispatch({ type: 'draft', sessionId, draft: '' })
    dispatch({ type: 'user', sessionId, id: crypto.randomUUID(), text: echo })
    const fail = (message: string) => {
      dispatch({ type: 'assistant', sessionId, id: crypto.randomUUID() })
      dispatch({ type: 'assistant-text', sessionId, text: message })
    }
    void tuiCreateParallel({
      parentId: sessionId,
      prompt,
      aside: true,
      // The card is named by the question, not by the expansion's first line.
      ...(title.trim() ? { title: title.trim() } : {}),
      // Same endpoint as the main conversation: its run names one per request,
      // and a child that only inherited the model NAME would lose the key.
      target: runTargetFor(sessionId),
    })
      .then((res) => {
        if (!res.ok) fail(`旁路对话启动失败：${res.message ?? '宿主拒绝'}`)
      })
      .catch((err: unknown) => {
        fail(`旁路对话启动失败：${err instanceof Error ? err.message : String(err)}`)
      })
  }

  return {
    state,
    dispatch,
    setMode: (mode) => dispatch({ type: 'mode', mode }),
    cancel,
    regenerate: () => {
      if (sessionOwnsRun(state, session.id)) return
      const sessionId = session.id
      if (!session.messages.some((message) => message.role === 'user')) return
      if (!tuiLiveRef.current) {
        appendLocalNotice(sessionId, {
          severity: 'info',
          title: '演示模式不支持重新生成',
          data: { error: '请连接 TUI host', reason: '演示模式', source: 'desktop' },
        })
        return
      }
      // Web's regenerate: the host aborts whatever is running, drops the last
      // answer and re-runs the same user turn. Rebinding model/reasoning first
      // keeps the retry on this conversation's provider, not the previous one.
      abortRef.current?.abort()
      bodyLoadAbortRef.current?.abort()
      dispatch({ type: 'retry-start', sessionId, id: crypto.randomUUID() })
      dispatch({ type: 'running', running: true, sessionId })
      dispatch({ type: 'run-phase', phase: '生成中', sessionId })
      pendingBySessionRef.current.set(sessionId, [])
      void (async () => {
        const boundModel = session.modelId ?? getLlmHub().activeModelId
        if (boundModel && getLlmHub().activeModelId !== boundModel) {
          await activateModel(boundModel)
        }
        await syncActiveModelToHost()
        await syncActiveReasoningToHost(reasoningForSession(sessionId), sessionId)
        // A regenerate starts a fresh run on the host, which needs the project
        // binding just as much as a typed turn does.
        const boundWorkspace = await bindWorkspace(sessionId, sessionId)
        if (!boundWorkspace.ok) {
          dispatch({ type: 'running', running: false, sessionId })
          dispatch({ type: 'run-phase', phase: null, sessionId })
          appendLocalNotice(sessionId, {
            severity: 'warn',
            title: `${boundWorkspace.message}。本轮未发送`,
            data: { error: boundWorkspace.message, reason: boundWorkspace.message },
          })
          return
        }
        const res = await tuiRegenerate(sessionId, runTargetFor(sessionId))
        if (!res.ok) {
          // Scoped to THIS conversation: an unscoped `running: false` clears
          // whatever chat the shell believes is running, which may be another
          // project's live turn.
          dispatch({ type: 'running', running: false, sessionId })
          dispatch({ type: 'run-phase', phase: null, sessionId })
          const message = res.message ?? 'TUI host 未响应'
          appendLocalNotice(sessionId, {
            severity: 'error',
            title: `重新生成失败：${message}`,
            final: true,
            data: { error: message, reason: '重新生成失败', action: 'regenerate' },
          })
        }
      })()
    },
    attachFile: async (file) => {
      if (!tuiLiveRef.current) return { ok: false, message: 'TUI host 未连接，无法上传附件' }
      const sessionId = session.id
      const uploaded = await tuiUploadAttachment(file, file.name)
      if (!uploaded.ok || !uploaded.attachment) {
        return { ok: false, message: attachErrorMessage(file, uploaded) }
      }
      const stored = uploaded.attachment
      dispatch({
        type: 'attach',
        sessionId,
        attachment: {
          id: stored.id,
          name: stored.filename,
          size: stored.size,
          contentType: stored.contentType,
          ...(stored.contentType.startsWith('image/')
            ? { previewUrl: `${getTuiHostBase()}/attachments/${stored.id}` }
            : {}),
        },
      })
      return { ok: true }
    },
    detachAttachment: (id) => dispatch({ type: 'detach', sessionId: session.id, id }),
    prefetchOlder: (targetId, pages = HISTORY_PREWARM_PAGES) => {
      // One request per conversation at a time: a scroll gesture fires dozens
      // of events, and they must not become dozens of page reads.
      if (prefetchRef.current.has(targetId)) return
      const cursor = stateRef.current.historyBySession[targetId]
      if (!cursor?.hasMore) return
      prefetchRef.current.set(targetId, true)
      setOlderBusySession(targetId)
      void (async () => {
        try {
          // One read for the whole warm-up: the host re-reads and re-parses
          // the JSONL per request, so three 60-block calls cost three times
          // what one 180-block call does.
          const page = await tuiFetchHistory(targetId, {
            before: cursor.start,
            limit: pages * HISTORY_PAGE,
          })
          // Failure or an empty page leaves the cursor where it was: the next
          // scroll retries instead of skipping blocks.
          if (!page || page.blocks.length === 0) return
          dispatch({
            type: 'history-page',
            sessionId: targetId,
            prepend: true,
            messages: messagesFromTuiBlocks(page.blocks),
            start: page.start,
            hasMore: page.hasMore,
          })
        } finally {
          prefetchRef.current.delete(targetId)
          setOlderBusySession((current) => (current === targetId ? null : current))
        }
      })()
    },
    loadingOlder: olderBusySession === session.id,
    send: (override) => {
      let text = (override ?? session.draft).trim()
      if (!text) return
      const inv = parseInvocation(text)
      // `/btw` opens a temporary conversation of its own, so it runs BESIDE
      // the current turn: the busy guard must not refuse it, and the run must
      // not be queued behind the active one.
      const aside = inv?.prefix === '/' && inv.command.toLowerCase() === 'btw'
      // Another conversation's run must not block this one: the host keys
      // runs by sessionId and runs them concurrently.
      if (!aside && sessionOwnsRun(state, session.id)) return
      const staged = state.attachmentsBySession[session.id] ?? []

      if (inv && inv.prefix === '/') {
        const pluginSlash = findPluginSlash(plugins, inv.command)
        const live = tuiLiveRef.current
        if (pluginSlash && dispatchTuiSlash(inv.command, inv.args, { live }) == null) {
          void Promise.resolve()
            .then(() => pluginSlash.run(inv.args))
            .then((message) => {
              if (typeof message === 'string' && message.trim()) {
                replyLocal(session.id, text, message)
                return
              }
              dispatch({ type: 'draft', sessionId: session.id, draft: '' })
            })
            .catch((err: unknown) => {
              const message = err instanceof Error ? err.message : String(err)
              const title = `/${pluginSlash.name} 失败：${message}`
              replyNotice(session.id, text, errorNotice(title, message))
            })
          return
        }
        const tui = dispatchTuiSlash(inv.command, inv.args, { live })
        if (tui) {
          if (tui.kind === 'help') {
            // The list is a panel: the transcript keeps `/help` and nothing else.
            dispatch({ type: 'draft', sessionId: session.id, draft: '' })
            dispatch({ type: 'user', sessionId: session.id, id: crypto.randomUUID(), text })
            dispatch({ type: 'dialog', dialog: 'help' })
            return
          }
          if (tui.kind === 'error') {
            replyNotice(session.id, text, errorNotice(tui.message))
            return
          }
          if (tui.kind === 'handled') {
            replyLocal(session.id, text, tui.message)
            return
          }
          if (tui.kind === 'expand') {
            // `/loop`, `/btw`, `/subagent`, `/init` and the objective form of
            // `/goal` are prompt expansions: hand them straight to the run.
            // Falling through would hit the "not wired" reply below.
            const prompt = tui.prompt
            // What the reader sees is the command they typed. The instruction
            // goes to the model only — displaying it made the transcript read
            // like the person had pasted the program's own prompt back.
            const echo = inv.raw.trim()
            if (tuiLiveRef.current) {
              // A temporary conversation, not a turn in this one.
              if (tui.command === 'btw') {
                startAsideTurn(session.id, prompt, echo, inv.args)
                return
              }
              // A goal has to exist before the clarify turn starts, or the
              // capsule has nothing to draw until the model reaches
              // `cmd::goal::update`. Best-effort: the turn runs either way.
              if (tui.command === 'goal' && inv.args.trim()) {
                void tuiGoalSet(inv.args.trim(), session.id)
              }
              startTui(session.id, prompt, staged, echo)
            } else {
              startDemo(session.id, stepsForDraft(prompt))
            }
            return
          }
          if (tui.kind === 'goal') {
            if (tui.action === 'get') {
              replyLocal(session.id, text, formatGoalStatusMessage(readGoal(session.id)))
              return
            }
            const action = tui.action
            void tuiGoalControl(action, session.id)
              .then((res) => {
                if (!res.ok) {
                  const title = `/goal ${action} 失败：${res.message ?? 'host 拒绝'}`
                  replyNotice(session.id, text, errorNotice(title, title, `/${action} 未生效`))
                  return
                }
                const goal =
                  res.goal && typeof res.goal === 'object'
                    ? (res.goal as SessionGoal)
                    : readGoal(session.id)
                const verb =
                  action === 'pause'
                    ? '已暂停'
                    : action === 'resume'
                      ? '已恢复'
                      : action === 'activate'
                        ? '已激活'
                        : '已清除'
                replyLocal(session.id, text, `${verb}\n${formatGoalStatusMessage(goal)}`)
                // `resume`/`activate` changes the goal but carries no turn;
                // the host names the prompt so this client can start it.
                if (res.followUp) {
                  startTui(session.id, res.followUp.prompt, [], res.followUp.display)
                }
              })
              .catch((err: unknown) => {
                const message = err instanceof Error ? err.message : String(err)
                const title = `/goal 失败：${message}`
                replyNotice(session.id, text, errorNotice(title, message))
              })
            return
          }
          if (tui.kind === 'plan') {
            if (tui.action === 'get') {
              replyLocal(session.id, text, formatPlanStatusMessage(readPlan(session.id)))
              return
            }
            const action = tui.action
            void tuiPlanStatus(action, session.id)
              .then((res) => {
                if (!res.ok) {
                  const title = `/plan ${action} 失败：${res.message ?? 'host 拒绝'}`
                  replyNotice(session.id, text, errorNotice(title, title, `/${action} 未生效`))
                  return
                }
                const plan =
                  res.plan && typeof res.plan === 'object'
                    ? (res.plan as SessionPlan)
                    : readPlan(session.id)
                const verb =
                  action === 'pause'
                    ? '已暂停'
                    : action === 'resume'
                      ? '已恢复'
                      : action === 'done'
                        ? '已标记完成'
                        : '已清除'
                replyLocal(session.id, text, `${verb}\n${formatPlanStatusMessage(plan)}`)
              })
              .catch((err: unknown) => {
                const message = err instanceof Error ? err.message : String(err)
                const title = `/plan 失败：${message}`
                replyNotice(session.id, text, errorNotice(title, message))
              })
            return
          }
          if (tui.kind === 'plan-create') {
            void tuiPlanCreate(tui.objective, tui.kindHint, session.id)
              .then((res) => {
                if (!res.ok) {
                  const title = `/plan 创建失败：${res.message ?? 'host 拒绝'}`
                  replyNotice(session.id, text, errorNotice(title, title, 'Plan 未创建'))
                  return
                }
                const plan =
                  res.plan && typeof res.plan === 'object'
                    ? (res.plan as SessionPlan)
                    : readPlan(session.id)
                replyLocal(session.id, text, `已创建 Plan\n${formatPlanStatusMessage(plan)}`)
              })
              .catch((err: unknown) => {
                const message = err instanceof Error ? err.message : String(err)
                const title = `/plan 创建失败：${message}`
                replyNotice(session.id, text, errorNotice(title, message, 'Plan 未创建'))
              })
            return
          }
          if (tui.kind === 'clear') {
            dispatch({ type: 'draft', sessionId: session.id, draft: '' })
            dispatch({ type: 'clear-transcript', sessionId: session.id })
            return
          }
          if (tui.kind === 'new_session') {
            dispatch({ type: 'draft', sessionId: session.id, draft: '' })
            if (!tuiLiveRef.current) {
              dispatch({ type: 'add-session', session: emptySession(session.projectId) })
              return
            }
            const projectId = session.projectId
            void tuiNewSession({ projectId, title: '新会话' }).then((created) => {
              if (created.id) void tuiPatchSessionMeta(created.id, { projectId, title: '新会话' })
              dispatch({
                type: 'add-session',
                session: emptySession(projectId, '新会话', created.id),
              })
            })
            return
          }
          if (tui.kind === 'compact') {
            dispatch({ type: 'draft', sessionId: session.id, draft: '' })
            void tuiCompact().then((res) => {
              // When compaction succeeded, the host emits a structured
              // `metaKind: 'compaction'` block rendered as a CompactionCard.
              // Only fall back to a local reply when nothing compacted or on
              // an older host that did not return structured compaction data.
              if (res.ok && res.compaction) {
                dispatch({
                  type: 'assistant-compact-note',
                  sessionId: session.id,
                  text: res.note ?? '已压缩上下文',
                  compaction: res.compaction,
                })
                return
              }
              const note = res.ok
                ? (res.note ?? '已压缩')
                : res.reason === 'disabled'
                  ? '压缩模块已禁用，/compact 未执行'
                  : res.reason === 'busy'
                    ? '当前有对话在进行，请稍后再试'
                    : res.reason === 'nothing'
                      ? '无需压缩：上下文未超过阈值，或已无可压缩的工具结果'
                      : (res.note ?? '压缩失败')
              replyNotice(session.id, text, {
                severity: res.ok ? 'info' : res.reason === 'nothing' ? 'info' : 'warn',
                title: note,
                data: { reason: note, ...(res.ok ? {} : { error: note }) },
              })
            })
            return
          }
          if (tui.kind === 'reasoning') {
            // Bind to this conversation, not to whatever the host last touched
            // — otherwise the next switch inherits it.
            setSessionReasoning(session.id, toReasoningEffort(tui.effort))
            void syncActiveReasoningToHost(undefined, session.id)
            replyLocal(session.id, text, `reasoning → ${tui.effort}（本会话）`)
            return
          }
          if (tui.kind === 'explore') {
            // The task panel is a read-only view: the model owns the run, so a
            // topic becomes a turn that calls workflow::explore. No topic just
            // opens the panel.
            dispatch({ type: 'draft', sessionId: session.id, draft: '' })
            dispatch({ type: 'side-pane', open: true })
            // Focus mode has no chat dock: bring the stage to its task tab.
            if (state.mode === 'focus') {
              dispatch({ type: 'active-surface', sessionId: session.id, surface: 'tasks' })
            }
            if (!tui.topic) return
            const prompt = [
              `用 workflow::explore 深入探索：${tui.topic}`,
              '深度用 deep；完成后把报告要点整理给我，不确定的地方用 code::map / rg 核实到 file:line。',
            ].join('\n')
            if (tuiLiveRef.current) startTui(session.id, prompt, staged)
            else startDemo(session.id, stepsForDraft(prompt))
            return
          }
          if (tui.kind === 'open_settings') {
            dispatch({ type: 'draft', sessionId: session.id, draft: '' })
            dispatch({ type: 'dialog', dialog: 'settings', section: tui.section })
            return
          }
          if (tui.kind === 'workflow') {
            dispatch({ type: 'draft', sessionId: session.id, draft: '' })
            void runWorkflowSlashAction(tui.action, { sessionId: session.id })
              .then((message) => replyLocal(session.id, text, message))
              .catch((err: unknown) => {
                const message = err instanceof Error ? err.message : String(err)
                const title = `/workflow 失败：${message}`
                replyNotice(session.id, text, errorNotice(title, message))
              })
            return
          }
          if (tui.kind === 'open_model') {
            dispatch({ type: 'draft', sessionId: session.id, draft: '' })
            dispatch({ type: 'dialog', dialog: 'model' })
            return
          }
          if (tui.kind === 'resume') {
            dispatch({ type: 'draft', sessionId: session.id, draft: '' })
            const resumeId = tui.id
            if (!resumeId) {
              void tuiFetchSessions().then((rows) => {
                if (rows.length === 0) {
                  replyLocal(session.id, text, '没有可恢复的会话。')
                  return
                }
                replyLocal(
                  session.id,
                  text,
                  rows
                    .slice(0, 20)
                    .map(
                      (r) =>
                        `${r.id.slice(0, 8)}…  ${r.title || '(untitled)'}  ${new Date(r.updatedAt).toLocaleString()}`,
                    )
                    .join('\n') + '\n\n用法：/resume <id>',
                )
              })
              return
            }
            void tuiResume(resumeId).then((loaded) => {
              const resumedStats = contextStatsAction(resumeId, loaded.contextStats)
              if (resumedStats) dispatch(resumedStats)
              if (!loaded.ok || !loaded.blocks) {
                const title = loaded.message || `未找到会话 ${resumeId}`
                replyNotice(session.id, text, errorNotice(title, title, '恢复会话失败'))
                return
              }
              const messages = messagesFromTuiBlocks(loaded.blocks)
              const exists = state.sessions.some((s) => s.id === resumeId)
              if (exists) {
                dispatch({ type: 'replace-messages', sessionId: resumeId, messages })
                dispatch({ type: 'select-session', id: resumeId })
              } else {
                dispatch({
                  type: 'add-session',
                  session: {
                    ...emptySession(session.projectId, loaded.title || '已恢复会话'),
                    id: resumeId,
                    messages,
                  },
                })
              }
              // A resumed conversation may still own a live (or parked) turn;
              // the transcript alone cannot say so.
              const buckets = pendingBySessionRef.current
              if (!buckets.has(resumeId)) buckets.set(resumeId, [])
              applyHostRunState(
                loaded.run ?? null,
                resumeId,
                dispatch,
                {
                  sessionId: resumeId,
                  pendingTools: buckets.get(resumeId)!,
                  pendingBySession: buckets,
                },
                { reask: true },
              )
              replyLocal(session.id, text, `已恢复：${loaded.title || resumeId}`)
            })
            return
          }
        }

        // TUI host 只接 TUI_SLASH_COMMANDS；勿把 web 斜杠展开成 cmd::*/workflow 等未接线工具提示
        if (tuiLiveRef.current) {
          replyLocal(
            session.id,
            text,
            `「/${inv.command}」在桌面 TUI 运行时未接线。\n` +
              TUI_SLASH_COMMANDS.map((c) => `/${c.name} — ${c.description}`).join('\n'),
          )
          return
        }

        const result = dispatchSlash(inv, { sessionId: session.id })
        if (result.kind === 'error') {
          replyNotice(session.id, text, errorNotice(result.message))
          return
        }
        if (result.kind === 'expand' || result.kind === 'btw') {
          text = result.kind === 'expand' ? result.prompt : result.expanded
        } else if (result.kind === 'passthrough') {
          text = result.text
        } else if (result.kind === 'workflow') {
          // Demo mode has no host run, but the workflow routes are independent
          // of the conversation — a connected host can still answer them.
          void runWorkflowSlashAction(result.action, { sessionId: session.id })
            .then((message) => replyLocal(session.id, text, message))
            .catch((err: unknown) => {
              const message = err instanceof Error ? err.message : String(err)
              const title = `/workflow 失败：${message}`
              replyNotice(session.id, text, errorNotice(title, message))
            })
          return
        } else if (result.kind === 'open_panel') {
          // The TUI opens a dedicated panel; the desktop shell has one Settings
          // surface, so the same command lands on the matching section instead
          // of telling the user to go find it.
          dispatch({
            type: 'dialog',
            dialog: 'settings',
            section: result.panel === 'workflows' ? '工作流' : '插件',
          })
          return
        } else if (result.kind === 'goal_control' || result.kind === 'plan_control') {
          const message =
            '该 web 斜杠命令依赖 gateway；桌面运行时走 TUI host，请用 /help 查看可用命令。'
          replyNotice(session.id, text, warnNotice(message, message, '依赖 gateway'))
          return
        }
      }

      // `$` resources belong to the HOST, not to this shell: ask it for the
      // roster before dispatching, or every `$name` answers "当前 Hub 无已安装
      // 资源" while the host has books and plugins installed.
      if (inv && inv.prefix === '$' && tuiLiveRef.current) {
        const echo = inv.raw.trim() || text
        dispatch({ type: 'draft', sessionId: session.id, draft: '' })
        void Promise.all([tuiFetchPlugins(), tuiFetchPluginFiles()])
          .then(([servers, files]) => {
            const result = dispatchSlash(inv, {
              sessionId: session.id,
              resources: hostSlashResources(servers, files),
            })
            if (result.kind === 'expand') {
              startTui(session.id, result.prompt, staged, echo)
              return
            }
            if (result.kind === 'btw') {
              // Same temporary-conversation rule as `/btw` itself.
              startAsideTurn(session.id, result.expanded, echo, inv.args)
              return
            }
            if (result.kind === 'open_panel') {
              dispatch({
                type: 'dialog',
                dialog: 'settings',
                section: result.panel === 'workflows' ? '工作流' : '插件',
              })
              return
            }
            if (result.kind === 'error') {
              replyNotice(session.id, text, errorNotice(result.message))
              return
            }
            replyLocal(session.id, text, '该 $ 资源暂未接线')
          })
          .catch((err: unknown) => {
            const message = err instanceof Error ? err.message : String(err)
            const title = `$ 命令失败：${message}`
            replyNotice(session.id, text, errorNotice(title, message))
          })
        return
      }

      if (tuiLiveRef.current) startTui(session.id, text, staged)
      else startDemo(session.id, stepsForDraft(text))
    },
    startHostTurn: (sessionId, prompt, display) => {
      if (!tuiLiveRef.current) return
      startTui(sessionId, prompt, [], display)
    },
    queue: (override) => {
      const text = (override ?? session.draft).trim()
      if (!text || !tuiLiveRef.current) return
      // The files staged in the composer belong to this turn, queued or not.
      // The bubble drew them only for a normal send, so a queued screenshot
      // disappeared the moment the host accepted the text — and the model never
      // saw it either, because only `text` crossed the wire.
      const attachments = state.attachmentsBySession[session.id] ?? []
      dispatch({ type: 'draft', sessionId: session.id, draft: '' })
      dispatch({
        type: 'user',
        sessionId: session.id,
        id: crypto.randomUUID(),
        text,
        ...(attachments.length > 0 ? { attachments } : {}),
      })
      // Cleared AFTER the bubble took its copy: the reducer keeps the chips on
      // the message, so the preview URL stays referenced by the transcript.
      dispatch({ type: 'attachments-clear', sessionId: session.id })
      void tuiQueue(text, session.id, attachments.map((item) => item.id).filter(Boolean))
    },
    sendParallel: async (override) => {
      const text = (override ?? session.draft).trim()
      if (!text) return { ok: false, message: '请输入任务内容' }
      if (!tuiLiveRef.current) return { ok: false, message: '并行任务需要连接 TUI 宿主' }
      // The child inherits the host session's model; the desktop's Hub id is
      // not a host model name and sending it as one produced a 404 before the
      // first token.
      const result = await tuiCreateParallel({
        parentId: session.id,
        prompt: text,
      })
      if (!result.ok) return { ok: false, message: result.message ?? '并行任务启动失败' }
      // The child keeps the prompt in its own conversation. The main chat only
      // receives the merged summary when it settles, so no user bubble here.
      dispatch({ type: 'draft', sessionId: session.id, draft: '' })
      dispatch({ type: 'attachments-clear', sessionId: session.id })
      return { ok: true }
    },
    session,
    project,
    commands,
    plugins,
    images,
  }
}
