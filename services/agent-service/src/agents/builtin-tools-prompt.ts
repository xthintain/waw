// 内置工具使用规范：每轮经 system 注入上游；压缩后再以 Grok 式 system_reminder 重注入。
import type { ToolRegistry } from '../business/tools/tool-registry'
import { isBuiltinToolDef, type RunToolSurface } from '../business/tools/run-tool-surface'

function briefDescription(description?: string, max = 72): string {
  const t = (description ?? '').replace(/\s+/g, ' ').trim()
  if (!t) return '（无说明）'
  return t.length <= max ? t : `${t.slice(0, max)}…`
}

/**
 * @deprecated 已由 buildPostCompactSystemReminder 整包替代；保留供旧测试/兼容引用。
 * 长上下文压缩后写入摘要 user 消息的单行提醒。
 */
export const CONTEXT_COMPRESSED_TOOL_REMINDER =
  '[提醒] 上文为压缩摘要；工具调用规范仍以 system 为准。读代码/跑命令请直接 function-call `shell_exec`；禁止正文 `<invoke>` 假调用；勿只在思考中重复「让我去看…」。'

/**
 * 工具调用硬规则（system + post-compact 共用）。
 * 「Available Skills」仅为能力目录叫法；执行协议只有 API function-call / tools[]。
 */
export const TOOL_CALLING_HARD_RULES = `## Tool calling（必须遵守）
- **唯一合法方式**：通过本轮 API 的 function-call / \`tools[]\` 发出结构化 \`tool_calls\`。只有这样工具才会被执行。
- **禁止**在助手正文或 thinking 里用 XML/伪代码假装调用，例如 \`<invoke …>\`、\`</invoke>\`、\`<tool_call>\`、\`<parameter>\`、\`run tool\` 文本块。这些**不会执行**，等同未调用。
- 「Available Skills」/ 工具目录只是清单，**不是**另一套 skill 调用协议；不要把目录名当 XML 标签写。
- 需要读文件/跑命令时：立即 function-call \`read_file\` / \`shell_exec\` 等，勿只写「让我去看…」而不发 \`tool_calls\`。`

/** 内置工具强制规范（与 AGENT_SYSTEM_PROMPT 互补，由 buildAgentSystemPrompt 拼接一次）。 */
export const BUILTIN_TOOLS_USAGE_SECTION = `## 内置工具（每轮 system 注入）
${TOOL_CALLING_HARD_RULES}

- **读文件/查代码/跑命令**：优先 function-call \`read_file\` / \`write_file\` / \`stat_path\` / \`shell_exec\`；禁止只在 reasoning/thinking 里反复写「让我去看…」而不调用工具。绑定远程目标时执行面在远端，语义与本机一致。
- **读图片**：\`read_image\`（工作区图片 / \`browser_use\` 截图保存后的路径）。用户聊天上传的图片会自动 OCR 并以 \`<waw:image_ocr>\` 块注入（与用户正文分离）；浏览器截图请自行调用 \`read_image\`。每次新对话、固定关 thinking。
- **动态工具**：\`register_tool\`（shell 模板）创建后本轮可直接调用；执行面同样走本机或远端。\`disable_tools\` / \`enable_tools\` / \`list_run_tools\` 管理广告面。
- **扩展/插件**：\`search_tools\` → \`load_tools\`；插件 \`search_plugins\` / \`install_plugin\`（npm）/ \`import_plugins\`（Claude/Codex MCP 配置文本）/ \`list_plugins\` / \`configure_plugin\` / \`reload_plugin\` / \`uninstall_plugin\`（控制面本机，与是否绑定远程无关）。
- **搜历史对话**：\`search_conversation_context\`。
- 工具结果由界面卡片展示；正文用自然语言总结，勿粘贴 shell JSON。
- 切换工作区：\`switch_workspace\`（须 HITL）：\`path\` 改当前 Project primary；\`workspaceId\` 迁移会话到另一 Project（多工作区关闭时 \`path\` 改全局根）。
- **Plan 模式**：\`plan_create\` / \`plan_update_todo\`（标题或状态）/ \`plan_delete_todo\` / \`plan_clear\` / \`plan_get\`（scaffold；写操作须 HITL，30s 默认同意）。一次只推进 **currentTodo**；与 \`/goal\` 同时活跃时 Goal 优先续跑。完整 TODO 只在 UI / \`.waw/plans\`。
- **会话标题**：侧栏标题仍为默认「新会话」时，本轮尽早 function-call \`set_session_title\`（短中文摘要，≤40 字）；只需一次。`

/** MCP / 扩展工具硬规则（compact 后单独重申，对齐 Grok system_reminder）。 */
export const MCP_TOOL_USAGE_RULES = `## MCP / 扩展工具规则
- 调用扩展（非内置）工具前：必须先 \`search_tools\`，再 \`load_tools\` 加载 schema，然后才能 function-call。
- **禁止**猜测扩展工具参数名；**禁止**对内置工具使用 search/load。
- 内置工具已在本轮 tools[] 中，直接 function-call。`

/** 从 registry 生成内置工具名目录（随注册表更新，避免手写遗漏）。 */
export function formatBuiltinToolsCatalog(registry: ToolRegistry): string {
  const tools = registry
    .list()
    .filter(isBuiltinToolDef)
    .sort((a, b) => a.name.localeCompare(b.name))
  const lines = ['', '## 内置工具名目录', '- 下列工具已在 tools[] 提供完整 schema，可直接调用。']
  if (tools.length === 0) {
    lines.push('- （无）')
    return lines.join('\n')
  }
  for (const d of tools) {
    lines.push(`- \`${d.name}\` — ${briefDescription(d.description)}`)
  }
  return lines.join('\n')
}

/**
 * Grok 式 post-compact `system_reminder`（对齐 xai-grok-shell `to_system_reminder_inner`）：
 * 独立 synthetic user，重钉「目录/扩展规则」；完整人格与内置 tool_calling 仍靠每轮 system（Grok 的 system 也不进 compact）。
 *
 * 内容侧重 Grok harness 段：Available Skills（≈内置+扩展目录）+ MCP search→call 硬规则。
 * 不含 Grok 的 TODO/subagent/edited-files（本产品暂无对等状态）。
 */
export function buildPostCompactSystemReminder(opts: {
  registry: ToolRegistry
  toolSurface: RunToolSurface
}): string {
  const skillsSection = [
    '## Available Skills',
    '- 下列为当前可用能力**目录**（压缩后重注入）。这不是 XML/skill 协议；真正调用只能走 function-call。',
    '- 完整 schema：内置已在 tools[]；扩展须 search_tools → load_tools，勿臆造参数。',
    formatBuiltinToolsCatalog(opts.registry)
      .trim()
      .replace(/^## 内置工具名目录/, '### Built-in tools'),
    opts.toolSurface
      .formatCatalogForPrompt()
      .trim()
      .replace(/^## 扩展工具目录（名称摘要）/, '### Extension / MCP tools'),
  ].join('\n')

  const mcpSection = [
    '## Connected MCP / Extension Tools',
    MCP_TOOL_USAGE_RULES.replace(/^## MCP \/ 扩展工具规则\n/, ''),
  ].join('\n')

  // 与 system 同文硬规则：长上下文后易漂成正文 <invoke>，此处整段重钉
  const body = [skillsSection, mcpSection, TOOL_CALLING_HARD_RULES].join('\n\n')
  return `<system-reminder>\n${body}\n</system-reminder>`
}
