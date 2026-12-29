// 对话运行相关动作：启动/续跑/重新生成/上传附件/预热历史/排队与并行。
import {
  getTuiHostBase,
  getTuiHostToken,
  tuiCancel,
  tuiCreateParallel,
  tuiEditAndResend,
  tuiFetchHistory,
  tuiNewSession,
  tuiPatchSessionMeta,
  tuiQueue,
  tuiRegenerate,
  tuiResumePeek,
  tuiRun,
  tuiSetWorkspace,
  tuiUploadAttachment,
} from '../agent/tui-host-api'
import type { TuiContextStats } from '../agent/tui-types'
import { messagesFromTuiBlocks } from '../agent/tui-history'
import {
  reasoningForSession,
  runTargetFor,
  syncActiveModelToHost,
  syncActiveReasoningToHost,
} from '../agent/tui-llm-sync'
import { rebaseSessionModel } from '../llm/session-models'
import { rebaseSessionReasoning } from '../llm/session-reasoning'
import { activateModel, getLlmHub } from '../llm/store'
import { playSteps } from '../play'
import { attachErrorMessage } from '../lib/attach-error'
import { workspaceBindingPlan } from '../lib/workspace-binding'
import { stepsForDraft } from '../fixtures'
import { HISTORY_PAGE, HISTORY_PREWARM_PAGES, sessionOwnsRun } from './state'
import { contextStatsAction } from './context-stats'
import type { ApiNoticeHelpers, ApiRunActions } from './api-shared'
import type { DesktopApiDeps } from './api'
import type { MessageAttachment, Step } from '../types'

export function createRunActions(deps: DesktopApiDeps, notices: ApiNoticeHelpers): ApiRunActions {
  const {
    state,
    dispatch,
    session,
    activeSessionRef,
    bodyLoadAbortRef,
    pendingBySessionRef,
    prefetchRef,
    tuiLiveRef,
    abortRef,
    setOlderBusySession,
    stateRef,
  } = deps
  const { appendLocalNotice } = notices

  const startDemo = (sessionId: string, steps: Step[]) => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const startedAt = Date.now()
    dispatch({ type: 'running', running: true, sessionId })
    dispatch({ type: 'draft', sessionId, draft: '' })
    void playSteps(sessionId, steps, dispatch, controller.signal).finally(() => {
      if (abortRef.current !== controller) return
      dispatch({ type: 'run-timing', sessionId, elapsedMs: Math.max(0, Date.now() - startedAt) })
      dispatch({
        type: 'run-outcome',
        sessionId,
        outcome: controller.signal.aborted ? 'interrupted' : 'done',
      })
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
    startDemo,
    bindWorkspace,
    startTui,
    startAsideTurn,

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

    editAndResend: (messageId, rawText) => {
      if (sessionOwnsRun(state, session.id)) return
      const text = rawText.trim()
      if (!text) return
      const sessionId = session.id
      const targetIdx = session.messages.findIndex(
        (message) => message.id === messageId && message.role === 'user',
      )
      if (targetIdx < 0) return
      const target = session.messages[targetIdx]!
      const userTurnFromEnd = session.messages
        .slice(targetIdx + 1)
        .filter((message) => message.role === 'user').length
      abortRef.current?.abort()
      bodyLoadAbortRef.current?.abort()
      dispatch({ type: 'edit-user-message', sessionId, messageId, text })
      if (!tuiLiveRef.current) {
        startDemo(
          sessionId,
          stepsForDraft(text).filter((step) => step.type !== 'user'),
        )
        return
      }
      dispatch({ type: 'assistant', sessionId, id: crypto.randomUUID() })
      dispatch({ type: 'running', running: true, sessionId })
      dispatch({ type: 'run-phase', phase: '生成中', sessionId })
      pendingBySessionRef.current.set(sessionId, [])
      void (async () => {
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
        const boundModel = session.modelId ?? getLlmHub().activeModelId
        if (boundModel && getLlmHub().activeModelId !== boundModel) {
          await activateModel(boundModel)
        }
        await syncActiveModelToHost()
        await syncActiveReasoningToHost(reasoningForSession(sessionId), sessionId)
        const res = await tuiEditAndResend(sessionId, {
          prompt: text,
          userTurnFromEnd,
          attachmentIds: (target.attachments ?? []).map((item) => item.id).filter(Boolean),
          target: runTargetFor(sessionId),
        })
        let liveId = sessionId
        if (res.id && res.id !== sessionId) {
          dispatch({ type: 'rebase-session-id', fromId: sessionId, toId: res.id })
          rebaseSessionModel(sessionId, res.id)
          rebaseSessionReasoning(sessionId, res.id)
          liveId = res.id
          activeSessionRef.current = res.id
        }
        if (!res.ok) {
          dispatch({ type: 'running', running: false, sessionId: liveId })
          dispatch({ type: 'run-phase', phase: null, sessionId: liveId })
          const message = res.message ?? 'TUI host 未响应'
          appendLocalNotice(liveId, {
            severity: 'error',
            title: `重新发送失败：${message}`,
            final: true,
            data: { error: message, reason: '重新发送失败', action: 'regenerate' },
          })
        }
      })().catch((err) => {
        dispatch({ type: 'running', running: false, sessionId })
        dispatch({ type: 'run-phase', phase: null, sessionId })
        const message = err instanceof Error ? err.message : String(err)
        appendLocalNotice(sessionId, {
          severity: 'error',
          title: `重新发送失败：${message}`,
          data: { error: message, reason: '重新发送失败', action: 'regenerate' },
        })
      })
    },

    attachFile: async (file) => {
      if (!tuiLiveRef.current) return { ok: false, message: 'TUI host 未连接，无法上传附件' }
      const sessionId = session.id
      const uploaded = await tuiUploadAttachment(file, file.name)
      if (!uploaded.ok || !uploaded.attachment) {
        return { ok: false, message: attachErrorMessage(file, uploaded) }
      }
      const stored = uploaded.attachment
      let previewUrl: string | undefined
      if (stored.contentType.startsWith('image/')) {
        const direct = `${getTuiHostBase()}/attachments/${stored.id}`
        previewUrl = direct
        // A token-protected host rejects a bare <img src> (no headers). Fetch
        // the bytes with the authenticated client and hand the UI a Blob URL.
        if (getTuiHostToken()) {
          try {
            const res = await fetch(direct)
            if (res.ok) previewUrl = URL.createObjectURL(await res.blob())
          } catch {
            // Keep the direct URL; the host will answer 403 rather than crash.
          }
        }
      }
      dispatch({
        type: 'attach',
        sessionId,
        attachment: {
          id: stored.id,
          name: stored.filename,
          size: stored.size,
          contentType: stored.contentType,
          ...(previewUrl ? { previewUrl } : {}),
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

    startHostTurn: (sessionId, prompt, display) => {
      if (!tuiLiveRef.current) return
      startTui(sessionId, prompt, [], display)
    },
  }
}
