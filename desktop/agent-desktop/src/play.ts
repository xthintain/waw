import type { Dispatch } from 'react'
import type { Action } from './store/actions'
import type { Step } from './types'

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function typewrite(
  full: string,
  signal: AbortSignal,
  onUpdate: (text: string) => void,
): Promise<void> {
  let acc = ''
  for (const ch of full) {
    if (signal.aborted) return
    acc += ch
    onUpdate(acc)
    await sleep(16, signal)
  }
}

export async function playSteps(
  sessionId: string,
  steps: Step[],
  dispatch: Dispatch<Action>,
  signal: AbortSignal,
): Promise<void> {
  let assistantId = ''
  let taskText = ''
  for (const step of steps) {
    if (signal.aborted) return
    if (step.type === 'user') {
      dispatch({ type: 'user', sessionId, id: crypto.randomUUID(), text: step.text })
      continue
    }
    if (!assistantId) {
      assistantId = crypto.randomUUID()
      dispatch({ type: 'assistant', sessionId, id: assistantId })
    }
    if (step.type === 'task') {
      taskText = step.text
      await typewrite(step.text, signal, (text) => {
        dispatch({ type: 'assistant-text', sessionId, text })
        dispatch({
          type: 'slot',
          sessionId,
          slot: {
            key: `task-${assistantId}`,
            kind: 'task',
            title: '任务',
            description: text,
            running: true,
          },
        })
      })
      if (signal.aborted) return
      dispatch({
        type: 'slot',
        sessionId,
        slot: {
          key: `task-${assistantId}`,
          kind: 'task',
          title: '任务',
          description: step.text,
          running: false,
        },
      })
      continue
    }
    if (step.type === 'body') {
      await typewrite(step.text, signal, (text) => {
        dispatch({
          type: 'assistant-text',
          sessionId,
          text: taskText ? `${taskText}\n\n${text}` : text,
        })
        dispatch({ type: 'stream', sessionId, text, fading: false })
      })
      if (signal.aborted) return
      dispatch({ type: 'stream', sessionId, text: step.text, fading: true })
      await sleep(320, signal)
      dispatch({ type: 'stream', sessionId, text: '', fading: false })
      continue
    }
    const id = crypto.randomUUID()
    dispatch({
      type: 'tool',
      sessionId,
      tool: {
        id,
        name: step.name,
        description: step.description,
        status: 'running',
        args: step.args,
        result: step.result,
        ...(step.diff ? { diff: step.diff } : {}),
        ...(step.diffTruncated ? { diffTruncated: true } : {}),
        ...(step.thinking ? { thinking: step.thinking } : {}),
      },
    })
    await sleep(720, signal)
    if (signal.aborted) return
    if (step.status === 'error') {
      dispatch({
        type: 'tool-result',
        sessionId,
        id,
        name: step.name,
        result: step.result,
        status: 'error',
      })
    } else {
      dispatch({ type: 'tool-done', sessionId, id })
    }
  }
}
