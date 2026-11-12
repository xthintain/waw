// 工作流内置工具：让模型按 ComfyUI 节点目录直接建图 / 存模板 / 跑 Run。
// 工具族按用途拆在 ./workflow-tools/（nodes / validate / templates / runs），
// 本文件只做注册汇总，导出面不变（tools-bootstrap 与 CLI 仍只 import 这里）。
import type { ToolRegistry } from '@desktop/shared/tools/tool-registry'
import type { WorkflowToolDeps } from './workflow-tools/shared'
import { registerNodeTools } from './workflow-tools/nodes'
import { registerRunTools } from './workflow-tools/runs'
import { registerTemplateTools } from './workflow-tools/templates'
import { registerValidateTools } from './workflow-tools/validate'

export type { WorkflowToolDeps } from './workflow-tools/shared'

export function registerWorkflowTools(registry: ToolRegistry, deps: WorkflowToolDeps): void {
  registerNodeTools(registry, deps)
  registerValidateTools(registry, deps)
  registerTemplateTools(registry, deps)
  registerRunTools(registry, deps)
}
