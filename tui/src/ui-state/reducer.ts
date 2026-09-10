import type { AgentState, StreamBlock, TopMetrics } from './model.js'

export interface AppState {
  metrics: TopMetrics
  agentState: AgentState
  blocks: StreamBlock[]
  startedAt: number
}

export type AppAction =
  | { type: 'append'; block: StreamBlock }
  | { type: 'setAgentState'; state: AgentState }
  | { type: 'setMetrics'; metrics: Partial<TopMetrics> }
  | { type: 'reset' }

export const initialMetrics: TopMetrics = {
  model: 'deepseek-ai/DeepSeek-V4-Flash-0731',
  reasoning: 'medium',
  ctxUsed: 6_000,
  ctxCap: 128_000,
  compactAt: 80,
  mm: true,
  branch: 'desktop-vscode',
  dirty: true,
}

export function initialState(now = Date.now()): AppState {
  return { metrics: initialMetrics, agentState: 'idle', blocks: [], startedAt: now }
}

export function appReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case 'append':
      return { ...state, blocks: [...state.blocks, action.block] }
    case 'setAgentState':
      return { ...state, agentState: action.state }
    case 'setMetrics':
      return { ...state, metrics: { ...state.metrics, ...action.metrics } }
    case 'reset':
      return initialState()
  }
}
