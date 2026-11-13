import type { PluginKind } from '@waw/shared-types'
import type { WorkflowSlashAction } from './workflow-action'

/** Slash 命令前缀：`/` 内置、`$` 资源、`@` 文件引用 */
export type SlashPrefix = '/' | '$' | '@'

export type SlashCategory = 'builtin' | 'resource' | 'reference'

/** Hub 中可用于 `$name` 匹配的资源（skill / mcp / plugin） */
export interface SlashResourceItem {
  id: string
  name: string
  kind: PluginKind
  description?: string
  /** skill 路径等 */
  path?: string
  /** 进程是否已激活（与「工具 schema 是否进模型」无关） */
  loaded?: boolean
  /** Hub 运行时状态：connected / error / installed … */
  status?: string
  readonly?: boolean
}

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
  | { kind: 'workflow'; action: WorkflowSlashAction }
  | { kind: 'open_panel'; panel: 'plugins' | 'workflows'; tab?: 'skill' | 'mcp' | 'plugin' }
  | {
      kind: 'goal_control'
      action: 'set' | 'pause' | 'resume' | 'clear' | 'get' | 'confirm'
      objective?: string
      message: string
    }
  | {
      kind: 'plan_control'
      action:
        'create' | 'pause' | 'resume' | 'done' | 'get' | 'clear' | 'update_todo' | 'delete_todo'
      objective?: string
      kindHint?: 'project' | 'feature' | 'problem'
      title?: string
      todoId?: string
      todoTitle?: string
      todoStatus?: import('@waw/shared-types').PlanTodoStatus
      message: string
    }
  | { kind: 'passthrough'; text: string }
  /** 裸 `/loop`：打开本会话的定时任务面板，不发起模型回合 */
  | { kind: 'schedules' }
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
