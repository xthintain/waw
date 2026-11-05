// HITL（人工审批）与 present 展示契约。

import type { PlanHitlAction } from './session.js'

export type HitlKind =
  'prompt' | 'shell_approval' | 'workspace_switch' | 'plan_approval' | 'present'

/**
 * One selectable answer for a HITL question (ask_human).
 *
 * `value` is what `hitl_response.response` carries back to the model; it
 * defaults to `label`. Every surface also offers an “Other / 自定义” escape
 * hatch, so an option list never traps the user in the model's framing.
 */
export interface HitlOption {
  value: string
  label: string
  description?: string
}

/** 展示给用户的一项：图/文件走 previewUrl；图示/文走内联源；html 为卡片内隔离片段。 */
export type PresentItemKind = 'image' | 'file' | 'mermaid' | 'markdown' | 'text' | 'html'

export type PresentSelectMode = 'pick_one' | 'pick_many' | 'confirm'

/** 隔离画廊排版：nine=三列方形九宫格；grid=自适应；list/row；custom=模型 html 为主。 */
export type PresentLayout = 'nine' | 'grid' | 'list' | 'row' | 'custom'

/** 展示项归属：审计/checkpoint 用；不含绝对路径与文件字节。 */
export type PresentOriginKind = 'workspace' | 'https' | 'data_url' | 'inline'

export interface PresentProvenance {
  origin: PresentOriginKind
  /** 相对 primary 根；workspace 来源 */
  relPath?: string
  /** https 来源的完整 URL */
  url?: string
  /** data_url 内容 sha256 hex，便于对账、不落原字节 */
  contentSha256?: string
  size?: number
}

export interface PresentItem {
  id: string
  kind: PresentItemKind
  title?: string
  caption?: string
  /** 工作区文件预览：相对 /api 的路径（JWT 拉取）或 https URL */
  previewUrl?: string
  mime?: string
  filename?: string
  size?: number
  mermaid?: string
  markdown?: string
  text?: string
  /** kind=html：卡片内 HTML 片段（服务端/前端会消毒） */
  html?: string
  provenance?: PresentProvenance
}

export interface PresentHitl {
  mode: PresentSelectMode
  allowSkip: boolean
  items: PresentItem[]
  layout?: PresentLayout
  /** 追加到默认皮肤之后的 CSS（消毒：禁 url/@import） */
  css?: string
  /** 替换画廊 DOM；可用 {{cards}} 嵌入默认卡片。点选须 data-present-id */
  html?: string
}

/** HITL 等待态：普通提问、Shell 黑名单、工作区切换、Plan 工具审批、展示选择。 */
export interface PendingHitl {
  callId: string
  prompt: string
  /** 所属会话：多标签 sync / hitl_resolved 时按会话清弹窗 */
  sessionId?: string
  kind?: HitlKind
  /** ask_human 给的候选答案；前端还会追加「Other / 自定义」。 */
  options?: HitlOption[]
  shell?: { command: string; matchedRule: string }
  workspace?: {
    /** move_workspace | move_session | set_global */
    mode?: 'move_workspace' | 'move_session' | 'set_global'
    from: string
    to: string
    reason?: string
    workspaceId?: string
    workspaceName?: string
    targetWorkspaceId?: string
    targetWorkspaceName?: string
  }
  plan?: {
    action: PlanHitlAction
    planId?: string
    title?: string
    /** 默认 30000；超时服务端自动同意 */
    timeoutMs: number
  }
  /** ui::present：卡片画廊，用户选择后 hitl_response JSON */
  present?: PresentHitl
}

/** 断点摘要：重连 sync 时下发，前端据此展示续跑/HITL。 */
export interface CheckpointSummary {
  requestId: string
  status: 'awaiting_hitl' | 'interrupted'
  pendingHitl?: PendingHitl
  updatedAt: string
}

/** Shell 黑名单审批：前端 hitl_response.response 约定值 */
export const SHELL_HITL_APPROVE = 'approve'
export const SHELL_HITL_DENY = 'deny'

/** 工作区根目录切换审批：与 Shell 共用 approve/deny 词表 */
export const WORKSPACE_HITL_APPROVE = SHELL_HITL_APPROVE
export const WORKSPACE_HITL_DENY = SHELL_HITL_DENY

/** Plan 工具审批（模型发起；30s 无响应默认同意） */
export const PLAN_HITL_APPROVE = SHELL_HITL_APPROVE
export const PLAN_HITL_DENY = SHELL_HITL_DENY
export const PLAN_HITL_TIMEOUT_MS = 30_000

/** 附件元数据（上传完成后方可用于对话）。 */
