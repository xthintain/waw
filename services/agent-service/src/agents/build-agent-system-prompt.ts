// 统一构建每轮 LLM system 提示：基础规范 + 内置工具规范 + 扩展目录 + 全局规则（各一段，不重复拼接）。
import type { WorkflowTemplate } from '@waw/shared-types'
import type { ToolRegistry } from '../business/tools/tool-registry'
import type { RunToolSurface } from '../business/tools/run-tool-surface'
import {
  BUILTIN_TOOLS_USAGE_SECTION,
  formatBuiltinToolsCatalog,
  formatBuiltinToolsUsage,
} from './builtin-tools-prompt'
import { TURN_END_PROTOCOL_SECTION } from './turn-end-protocol'
import { AGENT_SYSTEM_PROMPT } from './agent-system-prompt'
import { formatSkillBooksSection } from './skill-books'
import { buildSystemPromptForSession } from '../business/tools/workflow-session-tools'
import { buildSessionTitleNudge } from '../business/tools/set-session-title.tool'
import type { WorkflowFillSlot } from '../workflow/graph/fill-slots'
import { layerLogger } from '../shared/logger'

const log = layerLogger('build-agent-system-prompt', 'run', 'basic')

export interface BuildAgentSystemPromptOpts {
  registry: ToolRegistry
  toolSurface: RunToolSurface
  boundTemplate?: WorkflowTemplate | null
  fillSlots?: WorkflowFillSlot[]
  /** 本轮是否已压缩会话 history（仅影响是否在 system 末追加一行提醒） */
  contextCompressed?: boolean
  /** 当前会话标题；仍为默认占位时追加 set_session_title 提醒 */
  sessionTitle?: string
  /** 当前执行根（shell::exec 默认 cwd） */
  primaryRoot?: string
  writableRoots?: string[]
  remoteLabel?: string
  /** 与 workspace shell 策略一致；影响「能否用 cwd 参数」的提示 */
  allowCustomCwd?: boolean
  /** 额外说明（作为「## 附加说明」段注入） */
  extraSystem?: string
  /** 全局规则（AGENTS.md/CLAUDE.md）Grok 式 <system-reminder> 文本；每轮注入，非空才加 */
  agentsMdReminder?: string
}

/** 注入当前工作区，减少无谓 cd / 错误转义。 */
export function formatWorkspaceExecSection(opts: {
  primaryRoot: string
  writableRoots?: string[]
  remoteLabel?: string
  allowCustomCwd?: boolean
}): string {
  const roots =
    opts.writableRoots && opts.writableRoots.length > 0 ? opts.writableRoots : [opts.primaryRoot]
  const allowCustom = Boolean(opts.allowCustomCwd)
  const lines = [
    '## 执行工作区',
    `- 默认 cwd（\`shell::exec\` / 文件工具）：\`${opts.primaryRoot}\``,
    `- 可写根：${roots.map((r) => `\`${r}\``).join('、')}`,
  ]
  if (opts.remoteLabel) {
    lines.push(`- 远程目标：${opts.remoteLabel}（命令在远端执行，cwd 仍为上列根）`)
  }
  lines.push(
    `- **禁止**再写 \`cd ${opts.primaryRoot}\` / \`cd ${opts.primaryRoot} && …\`：进程已在该目录启动。`,
    allowCustom
      ? '- 进子目录：相对路径，或 `shell::exec.cwd`（须在可写根内）。'
      : '- 进子目录：只用相对路径（如 `ls services/foo`）；`cwd` 参数当前无效。',
    '- `shell::exec.command` 写**原样 shell**（如 `grep -rn "foo" src`）。协议 JSON 会自动处理引号转义；**不要**把 `\\"` 写进命令文本本身。',
  )
  return lines.join('\n')
}

/**
 * 构建单次 run 使用的 systemPrompt。
 * 由 gateway/workflow 在 run 开始时调用一次；agent-runner 每轮 LLM 请求复用同一字符串（不写入 memory）。
 */
export async function buildAgentSystemPrompt(opts: BuildAgentSystemPromptOpts): Promise<string> {
  const startedAt = Date.now()
  log.debug(
    { boundTemplate: Boolean(opts.boundTemplate), compressed: Boolean(opts.contextCompressed) },
    'build agent system prompt start',
  )
  const base =
    opts.boundTemplate != null
      ? await buildSystemPromptForSession({
          boundTemplate: opts.boundTemplate,
          fillSlots: opts.fillSlots,
        })
      : AGENT_SYSTEM_PROMPT

  const parts = [
    base.trim(),
    TURN_END_PROTOCOL_SECTION,
    BUILTIN_TOOLS_USAGE_SECTION,
    formatBuiltinToolsUsage(opts.registry),
    formatBuiltinToolsCatalog(opts.registry, opts.toolSurface),
    formatSkillBooksSection(),
    opts.toolSurface.formatCatalogForPrompt().trim(),
  ]

  if (opts.primaryRoot) {
    parts.push(
      formatWorkspaceExecSection({
        primaryRoot: opts.primaryRoot,
        writableRoots: opts.writableRoots,
        remoteLabel: opts.remoteLabel,
        allowCustomCwd: opts.allowCustomCwd,
      }),
    )
  }

  // 每轮注入项目约定（AGENTS.md/CLAUDE.md；项目内没有时是全局回退），保证规则新鲜且始终可见
  if (opts.agentsMdReminder?.trim()) {
    parts.push('## 项目约定（AGENTS.md / CLAUDE.md）', opts.agentsMdReminder.trim())
  }

  if (opts.contextCompressed) {
    parts.push(
      '## 上下文已压缩',
      '- 较早对话已折叠为摘要；内置工具规范仍以上文为准，读代码/执行命令请直接调用 shell::exec。',
    )
  }

  const titleNudge = buildSessionTitleNudge(opts.sessionTitle)
  if (titleNudge) parts.push(titleNudge)

  if (opts.extraSystem?.trim()) {
    parts.push('## 附加说明', opts.extraSystem.trim())
  }

  const result = parts.filter(Boolean).join('\n')
  log.debug({ len: result.length, ms: Date.now() - startedAt }, 'build agent system prompt done')
  return result
}
