// 工作流图 / 运行 / 模板契约。

import type { Session, SessionMessage } from './session.js'

export type WorkflowLink = [string, number]

export type WorkflowInputValue =
  | string
  | number
  | boolean
  | null
  | WorkflowLink
  | WorkflowInputValue[]
  | { [key: string]: WorkflowInputValue }

export interface WorkflowNodeUiMeta {
  x: number
  y: number
}

export interface WorkflowNode {
  class_type: string
  inputs: Record<string, WorkflowInputValue>
  _meta?: {
    title?: string
    ui?: WorkflowNodeUiMeta
  }
}

/** ComfyUI API prompt：nodeId → 节点 */
export type WorkflowPrompt = Record<string, WorkflowNode>

export interface WorkflowResources {
  memoryMb?: number
  cpuShares?: number
  diskMb?: number
  timeoutSec?: number
  network?: 'allow' | 'deny'
  /** 动态引擎：全局并发上限。就绪节点在并发额度内逐个放行（排队）。缺省=同一层全并发（原静态语义）。 */
  maxConcurrent?: number
}

export type WorkflowRunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

/** cgroup=直接写 cgroup；systemd=用户瞬时 slice；degraded=仅目录/超时 */
export type WorkflowSandboxMode = 'cgroup' | 'systemd' | 'degraded'

export interface CreateWorkflowRunRequest {
  /** 必绑会话：Agent 节点对话写入该 session 的 memory/DB */
  sessionId: string
  prompt: WorkflowPrompt
  resources?: WorkflowResources
}

export interface ValidateWorkflowRequest {
  prompt: WorkflowPrompt
}

export interface ValidateWorkflowResult {
  ok: boolean
  order?: string[]
  errors?: string[]
}

export type WorkflowNodeRunStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped'

export interface WorkflowNodeProgress {
  id: string
  classType: string
  status: WorkflowNodeRunStatus
  startedAt?: string
  endedAt?: string
  error?: string
}

export interface WorkflowRunSummary {
  id: string
  sessionId: string
  status: WorkflowRunStatus
  sandboxMode: WorkflowSandboxMode
  createdAt: string
  endedAt?: string
  error?: string
  /** Output 节点汇总值 */
  outputs?: Record<string, unknown>
  nodes?: WorkflowNodeProgress[]
  currentNodeId?: string
  progress?: { done: number; total: number }
}

/** GET /workflows/runs/:id/detail — 历史详情：Run + 图定义 + 绑定会话对话 */
export interface WorkflowRunDetail {
  run: WorkflowRunSummary
  /** 提交时的 prompt 图，用于分节点展示入参/脚本 */
  prompt: WorkflowPrompt
  sessionTitle?: string
  messages: SessionMessage[]
}

/** ComfyUI /object_info 对齐的节点目录条目 */
export type WorkflowObjectInfo = Record<string, Record<string, unknown>>

/** 已保存的工作流模板 */
export interface WorkflowTemplate {
  id: string
  name: string
  description: string
  prompt: WorkflowPrompt
  resources?: WorkflowResources
  createdAt: string
  updatedAt: string
}

export interface CreateWorkflowTemplateRequest {
  name: string
  description?: string
  prompt: WorkflowPrompt
  resources?: WorkflowResources
}

export interface UpdateWorkflowTemplateRequest {
  name?: string
  description?: string
  prompt?: WorkflowPrompt
  resources?: WorkflowResources
}

/** 模板可填入参槽位（入口节点字面量） */
export interface WorkflowFillSlot {
  key: string
  nodeId: string
  field: string
  classType: string
  valueType: 'string' | 'number' | 'boolean' | 'json'
  current: unknown
  label: string
}

/** POST /workflows/templates/:id/launch */
export interface LaunchWorkflowTemplateResult {
  session: Session
  template: WorkflowTemplate
  fillSlots: WorkflowFillSlot[]
}
