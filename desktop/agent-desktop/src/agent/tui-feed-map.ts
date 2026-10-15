import type { Dispatch } from 'react'
import type { Action } from '../store'
import type { TuiAgentEvent, TuiStreamBlock } from './tui-types'
import { setPendingHitl, clearPendingHitl } from './hitl-store'

let toolSeq = 0

function toolId(name: string): string {
  toolSeq += 1
  return `tui-tool-${name}-${toolSeq}`
}

/** TUI open labels → 对齐 web 的阶段文案 */
function phaseLabel(raw: string | undefined, fallback: string): string {
  const s = (raw ?? '').trim().toLowerCase()
  if (!s || s === 'agent' || s === 'run' || s === 'assistant') return fallback
  if (s === 'think' || s === 'thinking' || s === 'reason') return '思考中'
  if (s === 'tool' || s === 'tools') return '调用工具'
  return raw!.trim()
}

/** Map TUI AgentEvent → desktop store actions (+ HITL store). 对齐对齐 web 的块语义。 */
export function dispatchTuiAgentEvent(
  event: TuiAgentEvent,
  dispatch: Dispatch<Action>,
  ctx: { sessionId: string; lastToolIdRef: { current: string | null } },
): void {
  switch (event.type) {
    case 'state': {
      if (event.state === 'run') {
        dispatch({ type: 'running', running: true })
        dispatch({ type: 'run-phase', phase: '生成中' })
      } else if (event.state === 'done' || event.state === 'idle' || event.state === 'err') {
        dispatch({ type: 'thinking-finish', sessionId: ctx.sessionId })
        dispatch({ type: 'running', running: false })
        dispatch({ type: 'settle-slot', sessionId: ctx.sessionId })
        dispatch({ type: 'run-phase', phase: null })
        if (event.state === 'err') {
          dispatch({
            type: 'assistant-text-append',
            sessionId: ctx.sessionId,
            text: '\n\n（运行出错）',
          })
        }
      }
      return
    }
    case 'block': {
      applyBlock(event.block, dispatch, ctx)
      return
    }
    case 'hitl': {
      setPendingHitl({ id: event.id, prompt: event.prompt, suggest: event.suggest })
      dispatch({ type: 'run-phase', phase: '等待确认' })
      return
    }
    case 'hitlDone': {
      clearPendingHitl(event.id)
      return
    }
    default:
      return
  }
}

function applyBlock(
  block: TuiStreamBlock,
  dispatch: Dispatch<Action>,
  ctx: { sessionId: string; lastToolIdRef: { current: string | null } },
): void {
  switch (block.kind) {
    case 'open': {
      dispatch({ type: 'run-phase', phase: phaseLabel(block.label, '生成中') })
      return
    }
    case 'close': {
      dispatch({ type: 'thinking-finish', sessionId: ctx.sessionId })
      return
    }
    case 'text': {
      dispatch({ type: 'thinking-finish', sessionId: ctx.sessionId })
      dispatch({
        type: 'assistant-text-append',
        sessionId: ctx.sessionId,
        text: block.text,
      })
      dispatch({ type: 'run-phase', phase: '回复中' })
      return
    }
    case 'thinking': {
      dispatch({
        type: 'thinking-append',
        sessionId: ctx.sessionId,
        text: block.text ?? '',
      })
      dispatch({ type: 'run-phase', phase: '思考中' })
      return
    }
    case 'meta': {
      dispatch({ type: 'thinking-finish', sessionId: ctx.sessionId })
      dispatch({
        type: 'assistant-text-append',
        sessionId: ctx.sessionId,
        text: `\n（${block.err ? '错误' : '提示'}）${block.text}\n`,
      })
      return
    }
    case 'tool': {
      dispatch({ type: 'thinking-finish', sessionId: ctx.sessionId })
      dispatch({
        type: 'run-phase',
        phase: block.status === 'run' ? `工具 · ${block.name}` : `完成 · ${block.name}`,
      })
      if (block.status === 'run') {
        const id = toolId(block.name)
        ctx.lastToolIdRef.current = id
        dispatch({
          type: 'tool',
          sessionId: ctx.sessionId,
          tool: {
            id,
            name: block.name,
            description: block.note || block.name,
            status: 'running',
            args: block.note || '',
            result: '',
            surface: 'console',
          },
        })
        return
      }
      let id = ctx.lastToolIdRef.current
      if (!id) {
        id = toolId(block.name)
        ctx.lastToolIdRef.current = id
        dispatch({
          type: 'tool',
          sessionId: ctx.sessionId,
          tool: {
            id,
            name: block.name,
            description: block.note || block.name,
            status: 'done',
            args: block.note || '',
            result: block.output?.slice(0, 4000) || '',
            surface: 'console',
          },
        })
        return
      }
      if (block.output) {
        dispatch({
          type: 'tool-result',
          sessionId: ctx.sessionId,
          id,
          result: block.output.slice(0, 4000),
        })
      } else {
        dispatch({ type: 'tool-done', sessionId: ctx.sessionId, id })
      }
      return
    }
    case 'user':
    default:
      return
  }
}
