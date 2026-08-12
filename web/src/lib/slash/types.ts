/** Slash 命令前缀：`/` 内置、`$` 资源、`@` 文件引用 */
export type SlashPrefix = '/' | '$' | '@'

export type SlashCategory = 'builtin' | 'resource' | 'reference'

export interface SlashCommandDef {
  name: string
  prefix: SlashPrefix
  description: string
  usage: string
  category: SlashCategory
  /** false = 预装占位，仅提示 */
  implemented: boolean
  aliases?: string[]
  argsRequired?: boolean
  argPlaceholder?: string
}

export interface SlashInvocation {
  prefix: SlashPrefix
  command: string
  args: string
  raw: string
}

export type SlashDispatchResult =
  | { kind: 'expand'; prompt: string; command: string; meta?: Record<string, unknown> }
  | { kind: 'btw'; question: string; expanded: string }
  | { kind: 'workflow_stub'; message: string }
  | { kind: 'open_panel'; panel: 'plugins' | 'workflows'; tab?: 'skill' | 'mcp' | 'plugin' }
  | { kind: 'goal_control'; action: 'status' | 'pause' | 'resume' | 'clear'; message: string }
  | { kind: 'passthrough'; text: string }
  | { kind: 'error'; message: string }

export interface SlashSuggestItem {
  id: string
  prefix: SlashPrefix
  label: string
  description: string
  insertText: string
  implemented: boolean
}

export interface AtRefToken {
  start: number
  end: number
  query: string
  path: string
}

export interface GoalState {
  objective: string
  active: boolean
  paused: boolean
  updatedAt: string
}
