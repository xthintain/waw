import type { AgentStreamEvent } from '@waw/shared-types'
import type { Dispatch } from 'react'
import type { Action } from '../store'
import { chatMessagesFromApi } from './map'

/** 简化版流事件→桌面 store（对齐 web chat-stream-dispatch 主路径子集）。 */
export function dispatchDesktopStreamEvent(
  event: AgentStreamEvent,
  dispatch: Dispatch<Action>,
  ctx: { sessionId: string; requestIdRef: { current: string | null } },
): void {
  switch (event.type) {
    case 'run_started': {
      if (event.sessionId && event.sessionId !== ctx.sessionId) return
      ctx.requestIdRef.current = event.requestId
      dispatch({ type: 'running', running: true })
      return
    }
    case 'token': {
      if (ctx.requestIdRef.current && event.requestId !== ctx.requestIdRef.current) return
      dispatch({ type: 'assistant-text-append', sessionId: ctx.sessionId, text: event.text })
      return
    }
    case 'tool_call': {
      if (event.tool === 'session') return
      if (ctx.requestIdRef.current && event.requestId !== ctx.requestIdRef.current) return
      dispatch({
        type: 'tool',
        sessionId: ctx.sessionId,
        tool: {
          id: event.callId,
          name: event.tool,
          description: event.tool,
          status: 'running',
          args: typeof event.args === 'string' ? event.args : JSON.stringify(event.args ?? {}),
          result: '',
          surface: 'console',
        },
      })
      return
    }
    case 'tool_result': {
      if (ctx.requestIdRef.current && event.requestId !== ctx.requestIdRef.current) return
      const result =
        typeof event.result === 'string' ? event.result : JSON.stringify(event.result ?? {})
      dispatch({
        type: 'tool-result',
        sessionId: ctx.sessionId,
        id: event.callId,
        result: result.slice(0, 4000),
      })
      return
    }
    case 'done':
    case 'interrupted':
    case 'error': {
      if (ctx.requestIdRef.current && 'requestId' in event && event.requestId) {
        if (event.requestId !== ctx.requestIdRef.current) return
      }
      ctx.requestIdRef.current = null
      dispatch({ type: 'running', running: false })
      dispatch({ type: 'settle-slot', sessionId: ctx.sessionId })
      if (event.type === 'error') {
        dispatch({
          type: 'assistant-text-append',
          sessionId: ctx.sessionId,
          text: `\n\n（错误）${event.message}`,
        })
      }
      return
    }
    case 'memory_sync': {
      if (event.sessionId !== ctx.sessionId) return
      dispatch({
        type: 'replace-messages',
        sessionId: ctx.sessionId,
        messages: chatMessagesFromApi(event.messages),
      })
      if (event.activeRun) {
        ctx.requestIdRef.current = event.activeRun.requestId
        dispatch({ type: 'running', running: true })
        if (event.activeRun.text) {
          dispatch({
            type: 'assistant-text-append',
            sessionId: ctx.sessionId,
            text: event.activeRun.text,
          })
        }
      } else {
        dispatch({ type: 'running', running: false })
      }
      return
    }
    default:
      return
  }
}
