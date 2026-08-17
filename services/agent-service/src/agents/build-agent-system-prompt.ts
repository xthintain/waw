// 统一构建每轮 LLM system 提示：基础规范 + 内置工具规范 + 扩展目录（各一段，不重复拼接）。
import type { WorkflowTemplate } from '@waw/shared-types'
import type { ToolRegistry } from '../business/tools/tool-registry'
import type { RunToolSurface } from '../business/tools/run-tool-surface'
import { BUILTIN_TOOLS_USAGE_SECTION, formatBuiltinToolsCatalog } from './builtin-tools-prompt'
import { AGENT_SYSTEM_PROMPT } from './agent-system-prompt'
import { buildSystemPromptForSession } from '../business/tools/workflow-session-tools'
import { buildSessionTitleNudge } from '../business/tools/set-session-title.tool'
import type { WorkflowFillSlot } from '../workflow/graph/fill-slots'

export interface BuildAgentSystemPromptOpts {
  registry: ToolRegistry
  toolSurface: RunToolSurface
  boundTemplate?: WorkflowTemplate | null
  fillSlots?: WorkflowFillSlot[]
  /** 本轮是否已压缩会话 history（仅影响是否在 system 末追加一行提醒） */
  contextCompressed?: boolean
  /** 当前会话标题；仍为默认占位时追加 set_session_title 提醒 */
  sessionTitle?: string
  extraSystem?: string
}

/**
 * 构建单次 run 使用的 systemPrompt。
 * 由 gateway/workflow 在 run 开始时调用一次；agent-runner 每轮 LLM 请求复用同一字符串（不写入 memory）。
 */
export function buildAgentSystemPrompt(opts: BuildAgentSystemPromptOpts): string {
  const base =
    opts.boundTemplate != null
      ? buildSystemPromptForSession({
          boundTemplate: opts.boundTemplate,
          fillSlots: opts.fillSlots,
        })
      : AGENT_SYSTEM_PROMPT

  const parts = [
    base.trim(),
    BUILTIN_TOOLS_USAGE_SECTION,
    formatBuiltinToolsCatalog(opts.registry),
    opts.toolSurface.formatCatalogForPrompt().trim(),
  ]

  if (opts.contextCompressed) {
    parts.push(
      '## 上下文已压缩',
      '- 较早对话已折叠为摘要；内置工具规范仍以上文为准，读代码/执行命令请直接调用 shell_exec。',
    )
  }

  const titleNudge = buildSessionTitleNudge(opts.sessionTitle)
  if (titleNudge) parts.push(titleNudge)

  if (opts.extraSystem?.trim()) {
    parts.push('## 附加说明', opts.extraSystem.trim())
  }

  return parts.filter(Boolean).join('\n')
}
