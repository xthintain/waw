export type ToolHitlKind =
  'shell_approval' | 'workspace_switch' | 'plan_approval' | 'prompt' | 'present'

export type ToolCategoryMeta = {
  id: string
  label: string
}

/** 桌面壳内置工具目录条目（对齐 agent-service ToolDefinition 子集）。 */
export type BuiltinToolEntry = {
  name: string
  displayName: string
  category: string
  /** 列表一行摘要（中文优先） */
  summary: string
  /** 后端 description 原文（截断） */
  description: string
  hitl?: ToolHitlKind
}
