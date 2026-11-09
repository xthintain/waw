// 会话消息 / 计划 / 目标契约。

import type { AttachmentRef } from './attachments.js'
import type { LlmReasoningEffort } from './agent-events.js'
import type { CallToolResult } from './tools.js'

/** 持久化的工具执行快照（memory_sync / UI 消息落盘）。 */
export interface SessionToolRun {
  callId: string
  tool: string
  args: unknown
  status: 'running' | 'success' | 'error'
  result?: CallToolResult
  startedAt: number
  finishedAt?: number
  /** wire 瘦身：结果正文已截断（仅影响 sync/history 下发，不改落盘权威） */
  truncated?: boolean
}

/** 助手思考块（与正文/工具按事件顺序交错；流式时直接在正文时间线展示）。 */
export interface SessionThinkingBlock {
  kind: 'thinking'
  id: string
  text: string
  status: 'streaming' | 'done'
  startedAt: number
  finishedAt?: number
}

/** 助手消息结构化内容块：思考 / 文本 / 工具按事件顺序交错。 */
export type SessionAssistantBlock =
  { kind: 'text'; text: string } | { kind: 'tool'; run: SessionToolRun } | SessionThinkingBlock

/** 会话内面向 UI 的消息（与 LLM messages 解耦：工具轮次可折叠为展示文本）。 */
export interface SessionMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  createdAt: string
  /** 本条消息关联的附件（用户上传 / agent 产出） */
  attachments?: AttachmentRef[]
  /** 助手消息结构化块；重连 memory_sync 时用于还原 ToolExecutionCard */
  blocks?: SessionAssistantBlock[]
}

/** /goal 持久目标状态（对齐 Codex CLI Goals 生命周期） */
export type SessionGoalStatus =
  'clarifying' | 'awaiting_confirm' | 'active' | 'paused' | 'interrupted' | 'complete' | 'cleared'

export type SessionGoalPauseReason = 'user' | 'interrupt' | 'disconnect' | 'max_iterations'

/** 服务端 pursuit 轮询相位（不进 UI 长文） */
export type SessionGoalPursuitPhase = 'clarify' | 'audit' | 'continue'

export interface SessionGoal {
  objective: string
  status: SessionGoalStatus
  startedAt: string
  updatedAt: string
  /** 追求目标累计 token（估算） */
  tokensUsed: number
  /** 追求目标累计墙钟秒数 */
  timeUsedSeconds: number
  tokenBudget?: number
  /** 服务端自动续跑轮次（不含用户首条） */
  iterationCount: number
  /** subagent 澄清后的验收口径 */
  clarifiedObjective?: string
  pauseReason?: SessionGoalPauseReason
  pursuitPhase?: SessionGoalPursuitPhase
}

/** Plan 模式：建项目 / 做功能 / 解问题 */
export type SessionPlanKind = 'project' | 'feature' | 'problem'
export type SessionPlanStatus = 'active' | 'paused' | 'done' | 'cleared'

/**
 * 计划规模：决定这套模板这次要做到多细。
 *
 * 与 `kind` 正交——`kind` 选走哪条流程，`weight` 选走到多深。可选字段：
 * 本字段加入前写下的计划没有它，读取方一律按 `standard` 处理。
 */
export type PlanWeight = 'quick' | 'standard' | 'deep'
export const PLAN_WEIGHTS: readonly PlanWeight[] = ['quick', 'standard', 'deep']
export type PlanTodoStatus = 'pending' | 'in_progress' | 'completed' | 'skipped'
/** 计划三阶段：定位 → 实现 → 复核；每阶段对应一本随包技能书。 */
export type PlanStage = 'locate' | 'implement' | 'verify'

/** Plan TODO 的两种角色：可执行任务，或承载子项的子计划分组。 */
export type PlanTodoKind = 'task' | 'group'

/** 有序必须完成项（权威在 .waw/plans，不进模型上下文） */
export interface PlanTodoItem {
  id: string
  order: number
  title: string
  mustComplete: boolean
  status: PlanTodoStatus
  /** scaffold 步骤键，如 gather-requirements / write-principles */
  scaffoldStep: string
  /** plan.md 内锚点（标题 slug） */
  detailAnchor: string
  /**
   * 所属阶段。**可选**：本字段之前的旧计划、以及与 web 共享同一份 todos.json
   * 的旧客户端都没有它，读取方须按 scaffoldStep 回退（见 plan-stages.stageOfTodo）。
   */
  stage?: PlanStage
  /**
   * 父项 id；省略表示顶层项。**可选**：旧计划没有嵌套。
   * 嵌套只表达 UI/模型的组织关系，文件仍然是每个会话一份 plan。
   */
  parentId?: string
  /**
   * `task`（默认）= 可执行项；`group` = 子计划分组，本身不推进，
   * 状态由子项推导。旧计划缺省按 `task` 读。
   */
  kind?: PlanTodoKind
}

export interface SessionPlan {
  id: string
  sessionId: string
  kind: SessionPlanKind
  /** 缺省 = `standard`（旧计划与未升级的写入方都没有这个字段）。 */
  weight?: PlanWeight
  title: string
  objective: string
  status: SessionPlanStatus
  todos: PlanTodoItem[]
  /** 相对 workspaceRoot：.waw/plans/<id> */
  planDir: string
  createdAt: string
  updatedAt: string
}

export type PlanHitlAction = 'create' | 'update_todo' | 'delete_todo' | 'clear'

/** HITL 种类：提问、审批、向用户展示并选择。 */
export interface Session {
  id: string
  userId: string
  title: string
  createdAt: string
  updatedAt: string
  /** 归档后不出现在默认历史列表 */
  archived?: boolean
  /** 本会话选用的 Hub 模型 id */
  activeModelId?: string
  /** 会话级推理强度；省略则用模型 defaultReasoningEffort */
  reasoningEffort?: LlmReasoningEffort
  gitBranch?: string
  gitRemote?: string
  /** 工作流页「运行」绑定的模板 id；有值时暴露 workflow_fill_run */
  boundWorkflowTemplateId?: string
  /** 绑定的 SSH 远程目标 id；有值时 shell/计划落盘走远端 */
  remoteTargetId?: string
  /** 所属工作区 Project id（多工作区） */
  workspaceId?: string
}

/** Codex 风格本地工作区 Project：primary + 可选 extraRoots */
