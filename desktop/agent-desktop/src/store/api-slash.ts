// TUI host 运行时下的斜杠命令处理（`/help` `/goal` `/plan` `/resume` 等）。
import type { SessionGoal, SessionPlan } from '@waw/shared-types'
import {
  tuiCompact,
  tuiFetchSessions,
  tuiGoalControl,
  tuiGoalSet,
  tuiNewSession,
  tuiPatchSessionMeta,
  tuiPlanCreate,
  tuiPlanStatus,
  tuiResume,
} from '../agent/tui-host-api'
import { openPopover, openWorkshop } from '../agent/holographic-ui-store'
import { messagesFromTuiBlocks } from '../agent/tui-history'
import { applyHostRunState } from '../agent/tui-run-sync'
import { syncActiveReasoningToHost } from '../agent/tui-llm-sync'
import { toReasoningEffort } from '../llm/reasoning'
import { setSessionReasoning } from '../llm/session-reasoning'
import { emptySession, stepsForDraft } from '../fixtures'
import { formatGoalStatusMessage, readGoal } from '../slash/goal-store'
import { parseInvocation } from '../slash/parse'
import { formatPlanStatusMessage, readPlan } from '../slash/plan-store'
import type { dispatchTuiSlash } from '../slash/tui-commands'
import { runWorkflowSlashAction } from '../slash/workflow-action'
import { errorNotice } from './local-notice'
import { contextStatsAction } from './context-stats'
import type { ApiRuntime } from './api-shared'
import type { MessageAttachment } from '../types'

/**
 * Handle one parsed TUI slash command. Returns true when the command was
 * claimed here; an unknown `kind` falls through (false) so the caller can run
 * the not-wired reply / web fallback exactly as before.
 */
export function runTuiSlash(
  runtime: ApiRuntime,
  text: string,
  inv: NonNullable<ReturnType<typeof parseInvocation>>,
  tui: NonNullable<ReturnType<typeof dispatchTuiSlash>>,
  staged: MessageAttachment[],
): boolean {
  const {
    state,
    dispatch,
    session,
    tuiLiveRef,
    replyLocal,
    replyNotice,
    startTui,
    startDemo,
    startAsideTurn,
  } = runtime

  if (tui.kind === 'help') {
    // The list is a panel: the transcript keeps `/help` and nothing else.
    dispatch({ type: 'draft', sessionId: session.id, draft: '' })
    dispatch({ type: 'user', sessionId: session.id, id: crypto.randomUUID(), text })
    dispatch({ type: 'dialog', dialog: 'help' })
    return true
  }
  if (tui.kind === 'error') {
    replyNotice(session.id, text, errorNotice(tui.message))
    return true
  }
  if (tui.kind === 'handled') {
    replyLocal(session.id, text, tui.message)
    return true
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
        return true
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
    return true
  }
  if (tui.kind === 'goal') {
    if (tui.action === 'get') {
      replyLocal(session.id, text, formatGoalStatusMessage(readGoal(session.id)))
      return true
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
    return true
  }
  if (tui.kind === 'plan') {
    if (tui.action === 'get') {
      replyLocal(session.id, text, formatPlanStatusMessage(readPlan(session.id)))
      return true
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
    return true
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
    return true
  }
  if (tui.kind === 'clear') {
    dispatch({ type: 'draft', sessionId: session.id, draft: '' })
    dispatch({ type: 'clear-transcript', sessionId: session.id })
    return true
  }
  if (tui.kind === 'new_session') {
    dispatch({ type: 'draft', sessionId: session.id, draft: '' })
    if (!tuiLiveRef.current) {
      dispatch({ type: 'add-session', session: emptySession(session.projectId) })
      return true
    }
    const projectId = session.projectId
    void tuiNewSession({ projectId, title: '新会话' }).then((created) => {
      if (created.id) void tuiPatchSessionMeta(created.id, { projectId, title: '新会话' })
      dispatch({
        type: 'add-session',
        session: emptySession(projectId, '新会话', created.id),
      })
    })
    return true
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
    return true
  }
  if (tui.kind === 'reasoning') {
    // Bind to this conversation, not to whatever the host last touched
    // — otherwise the next switch inherits it.
    setSessionReasoning(session.id, toReasoningEffort(tui.effort))
    void syncActiveReasoningToHost(undefined, session.id)
    replyLocal(session.id, text, `reasoning → ${tui.effort}（本会话）`)
    return true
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
    } else {
      openPopover('tasks')
    }
    if (!tui.topic) return true
    const prompt = [
      `用 workflow::explore 深入探索：${tui.topic}`,
      '深度用 deep；完成后把报告要点整理给我，不确定的地方用 code::map / rg 核实到 file:line。',
    ].join('\n')
    if (tuiLiveRef.current) startTui(session.id, prompt, staged)
    else startDemo(session.id, stepsForDraft(prompt))
    return true
  }
  if (tui.kind === 'open_settings') {
    dispatch({ type: 'draft', sessionId: session.id, draft: '' })
    const section = tui.section
    if (section === '工具与权限') openWorkshop('capabilities', { capabilitiesTab: 'tools' })
    else if (section === '内置 Skill') openWorkshop('capabilities', { capabilitiesTab: 'skills' })
    else if (section === '插件') openWorkshop('capabilities', { capabilitiesTab: 'plugins' })
    else if (section === '模块') openWorkshop('capabilities', { capabilitiesTab: 'modules' })
    else if (section === '工作流') openWorkshop('capabilities', { capabilitiesTab: 'workflows' })
    else if (section === '通用') openPopover('brand')
    else dispatch({ type: 'dialog', dialog: 'settings', section })
    return true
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
    return true
  }
  if (tui.kind === 'open_model') {
    dispatch({ type: 'draft', sessionId: session.id, draft: '' })
    dispatch({ type: 'dialog', dialog: 'model' })
    return true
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
      return true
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
      const buckets = runtime.pendingBySessionRef.current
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
    return true
  }
  return false
}
