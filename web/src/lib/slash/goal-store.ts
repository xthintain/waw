import type { GoalState } from './types'

const KEY = 'waw.goal'

export function readGoal(): GoalState | null {
  try {
    const raw = sessionStorage.getItem(KEY)
    if (!raw) return null
    return JSON.parse(raw) as GoalState
  } catch {
    return null
  }
}

export function writeGoal(state: GoalState | null): void {
  try {
    if (!state) sessionStorage.removeItem(KEY)
    else sessionStorage.setItem(KEY, JSON.stringify(state))
  } catch {
    // ignore
  }
}

export function setGoalObjective(objective: string): GoalState {
  const state: GoalState = {
    objective,
    active: true,
    paused: false,
    updatedAt: new Date().toISOString(),
  }
  writeGoal(state)
  return state
}

export function patchGoal(patch: Partial<GoalState>): GoalState | null {
  const cur = readGoal()
  if (!cur) return null
  const next = { ...cur, ...patch, updatedAt: new Date().toISOString() }
  writeGoal(next)
  return next
}

export function clearGoal(): void {
  writeGoal(null)
}

export function goalContinuationPrompt(objective: string): string {
  return [
    '[系统 — /goal 续跑]',
    `继续 pursuit 目标：${objective}`,
    '若已完成则总结并声明完成；否则推进下一项未完成步骤。',
  ].join('\n')
}
