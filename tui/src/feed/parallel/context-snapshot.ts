// feed/parallel/context-snapshot.ts — the bounded view of the main session.
//
// The child must NOT receive the parent's transcript. What it actually needs is
// what the parent is doing right now: the current ask, the plan, the files it
// wrote, the tools still in flight, and the locks it holds. Every field is
// clipped so a long conversation cannot turn into a second context.
import { llmUserText, type LlmMessage } from '@waw/llm-compat'
import type { TaskSummary } from '../../agent/task-registry.js'
import type { SessionState } from '../session-state.js'
import type { ParallelContextSnapshot, ParallelLockView } from './types.js'

const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max)}…`

function userText(m: LlmMessage | undefined): string {
  if (!m || m.role !== 'user') return ''
  return clip(llmUserText(m.content).replace(/\s+/g, ' ').trim(), 1200)
}

export function lastUserText(state: SessionState): string {
  for (let i = state.history.length - 1; i >= 0; i -= 1) {
    const text = userText(state.history[i])
    if (text) return text
  }
  return ''
}

export interface PlanView {
  objective: string
  currentTodo: string | null
  todos: string[]
}

export function buildParallelContext(input: {
  parent: SessionState
  plan: PlanView | null
  tasks: TaskSummary[]
  locks: ParallelLockView[]
  now?: number
}): ParallelContextSnapshot {
  const { parent, plan, tasks, locks } = input
  const recentUserTurns: string[] = []
  for (let i = parent.history.length - 1; i >= 0 && recentUserTurns.length < 3; i -= 1) {
    const text = userText(parent.history[i])
    if (text) recentUserTurns.push(clip(text, 200))
  }
  recentUserTurns.reverse()

  const inFlight = [...parent.inFlightTools.entries()]
  const current = inFlight.length > 0 ? inFlight[inFlight.length - 1]![1] : null

  const recentToolCalls: ParallelContextSnapshot['recentToolCalls'] = []
  for (let i = parent.blocks.length - 1; i >= 0 && recentToolCalls.length < 15; i -= 1) {
    const block = parent.blocks[i]
    if (!block || block.kind !== 'tool') continue
    recentToolCalls.push({
      name: block.name,
      ...(block.intent ? { intent: clip(block.intent, 160) } : {}),
      status: block.status,
      at: 0,
    })
  }
  recentToolCalls.reverse()
  for (const [name, tool] of inFlight) {
    recentToolCalls.push({
      name,
      ...(tool.intent ? { intent: clip(tool.intent, 160) } : {}),
      status: 'run',
      at: tool.startedAt,
    })
  }

  return {
    parentId: parent.id,
    title: parent.manualTitle ?? parent.parallel?.title ?? '',
    status: parent.controller ? 'running' : 'idle',
    objective: lastUserText(parent),
    recentUserTurns,
    currentTool: current
      ? {
          name: inFlight.find(([, value]) => value === current)?.[0] ?? 'tool',
          ...(current.intent ? { intent: clip(current.intent, 160) } : {}),
          startedAt: current.startedAt,
        }
      : null,
    plan,
    editedFiles: parent.editLedger.entries().map((e) => ({
      path: e.path,
      added: e.added,
      removed: e.removed,
      ...(e.updatedAt ? { updatedAt: e.updatedAt } : {}),
    })),
    runningTasks: tasks.slice(0, 10).map((t) => ({
      id: t.id,
      command: clip(t.command, 200),
      cwd: t.cwd,
      startedAt: t.startedAt,
    })),
    locks: locks.slice(0, 30),
    recentToolCalls: recentToolCalls.slice(-20),
    snapshotAt: new Date(input.now ?? Date.now()).toISOString(),
  }
}
