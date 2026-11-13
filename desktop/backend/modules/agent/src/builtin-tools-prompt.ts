// 内置工具使用规范：每轮经 system 注入上游；压缩后再以 Grok 式 system_reminder 重注入。
// 内置工具名目录与使用帮助均由 registry + ToolDefinition.usage 自动生成，避免手写遗漏/漂移。
import type { ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { isBuiltinToolDef, type RunToolSurface } from '@desktop/tool/run-tool-surface'
import { isReadImageToolName } from '@desktop/session/tools/session-tool-disables'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('builtin-tools-prompt', 'run', 'basic')

function briefDescription(description?: string, max = 72): string {
  const t = (description ?? '').replace(/\s+/g, ' ').trim()
  if (!t) return '（无说明）'
  return t.length <= max ? t : `${t.slice(0, max)}…`
}

/**
 * 工具调用硬规则（system + post-compact 共用）。
 * 「Available Skills」仅为能力目录叫法；执行协议只有 API function-call / tools[]。
 */
export const TOOL_CALLING_HARD_RULES = `## Tool calling（必须遵守）
- **唯一合法方式**：通过本轮 API 的 function-call / \`tools[]\` 发出结构化 \`tool_calls\`。只有这样工具才会被执行。
- **禁止**在助手正文或 thinking 里用 XML/伪代码假装调用，例如 \`<invoke …>\`、\`</invoke>\`、\`<tool_call>\`、\`<parameter>\`、\`run tool\` 文本块。这些**不会执行**，等同未调用。
- 「Available Skills」/ 工具目录只是清单，**不是**另一套 skill 调用协议；不要把目录名当 XML 标签写。
- 需要读文件/跑命令时：立即 function-call \`fs::read_file\` / \`shell::exec\` 等，勿只写「让我去看…」而不发 \`tool_calls\`。
- **缺必要入参时禁止空调用/死循环**：当工具要求一个你手上没有的值（如某张「prompt」图、「templateId」）时，先调读工具取得它（workflow::get_template / workflow::list_templates / workflow::list_nodes 等），取不到就**停下并向用户说明缺什么、需要用户提供什么**；不要传空串/空对象反复调用同一工具，也不要重复发起多次相同失败调用。
- **禁止输出“占位”式假调用文本**：不要输出「占位 workflow::xxx 完成…」、「<invoke>」之类的伪调用描述来假装工具已执行。要执行就真正 function-call；不执行就在正文用自然语言说明进展。
- **入参严格按工具 JSON Schema 的 required 提供**：每个必填参数都必须给出真实值，不能传空串（"" / "  "）、空对象 {}、空数组 [] 或缺字段，否则工具会失败。若某项必填值你手上没有，就先用读取类工具取得它，或停下向用户索取；不要用占位空值硬填。
- **工具调用绝不写入正文**：真正要执行工具，就通过本轮 tools[] 发出结构化 tool_call（含其参数）；不要在正文打印「调用 workflow::xxx(…)」「参数：{…}」「结果：…」「占位 … 完成 …」这类文字来假装调用或假装有结果。`

/** 从 registry 生成内置工具名目录（随注册表更新，避免手写遗漏）。 */
export function formatBuiltinToolsCatalog(
  registry: ToolRegistry,
  toolSurface?: RunToolSurface,
): string {
  const tools = registry
    .list()
    .filter(isBuiltinToolDef)
    .filter((d) => !toolSurface?.isDisabled(d.name) || isReadImageToolName(d.name))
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

/** 从 registry + 各工具 usage 自动生成「使用帮助」段（有 usage 才生成，避免空条目）。 */
export function formatBuiltinToolsUsage(registry: ToolRegistry): string {
  const tools = registry
    .list()
    .filter(isBuiltinToolDef)
    .filter((d) => d.usage && d.usage.trim().length > 0)
    .sort((a, b) => a.name.localeCompare(b.name))
  if (tools.length === 0) return ''
  const lines = ['## 内置工具使用帮助', '- 以下为关键内置工具的调用要点（由工具定义自动注入）。']
  for (const d of tools) {
    const usage = (d.usage ?? '').trim()
    const oneLine = usage.replace(/\s+/g, ' ').trim()
    lines.push(`- **\`${d.name}\`**：${oneLine}`)
  }
  return lines.join('\n')
}

/** 内置工具强制规范（与 AGENT_SYSTEM_PROMPT 互补，由 buildAgentSystemPrompt 拼接一次）。 */
export const BUILTIN_TOOLS_USAGE_SECTION = `## 内置工具（每轮 system 注入）
${TOOL_CALLING_HARD_RULES}

- 工具结果由界面卡片展示；正文用自然语言总结，勿粘贴 shell JSON。
- 切换工作区：\`workspace::switch\`（须 HITL）：\`path\` 按目标根目录查/建工作区并迁入本会话（可用 \`workspaceName\` 命名新工作区；缺省取路径名；命中既有工作区则复用）；\`workspaceId\` 把会话迁回已有工作区（同一份历史，不复制记录）。多工作区关闭时 \`path\` 改全局根。
- **Plan 模式**：\`cmd::plan::create\` / \`cmd::plan::update_todo\`（标题或状态）/ \`cmd::plan::delete_todo\` / \`cmd::plan::clear\` / \`cmd::plan::get\`（scaffold；写操作须 HITL，30s 默认同意）。一次只推进 **currentTodo**；最后一个 must todo 完成后必须用 \`cmd::plan::update status="done"\` 显式结束计划（不会自动结束，留着 active 会继续驱动对话）。与 \`/goal\` 同时活跃时 Goal 优先续跑（先澄清再追求）。完整 TODO 只在 UI / \`.waw/plans\`。
- **会话标题**：侧栏标题仍为默认「新会话」时，本轮尽早 function-call \`session::set_title\`（短中文摘要，≤40 字）；只需一次。
- **向用户展示**：\`ui::present\` 在**聊天主页面**隔离画廊（默认九宫格，不是弹窗）。layout=nine|grid|list|row|custom；可用 css/html 改皮肤（\`{{cards}}\`、\`data-present-id\`）。kind 含 image/file/mermaid/markdown/text/html。工具结果含 \`action\` / \`selected\` / \`comment\`：\`reject\` 或有 comment 表示用户不满意，按反馈再展示，勿忽略 comment。
- **百度网盘**：\`bdy::ls\` / \`bdy::search\` 查询；\`bdy::mkdir\` 创建目录；\`bdy::rm\` 删除；\`bdy::cp\` 复制；\`bdy::mv\` 移动。默认 cmd 空间 \`/apps/baiduyunStorage\`（对齐 bdy cmd）；整盘用 \`space=home\`。写操作走已登录网盘凭据，只读临时 token 会失败。
- **指派子 agent 模型**：先 \`llm::list_models\` 取 Hub \`id\`，再 \`cmd::subagent\` 的 \`task.modelId\` 填该 id（也可用上游 model 名）。未指定则继承本轮主对话模型。
- **扩展/插件**：\`tool::search\` → \`tool::load\`；插件 \`plugin::search\` / \`plugin::install\`（npm）/ \`plugin::import\`（Claude/Codex MCP 配置文本）/ \`plugin::list\` / \`plugin::configure\` / \`plugin::reload\` / \`plugin::uninstall\`（控制面本机，与是否绑定远程无关）。
- **搜历史对话**：\`session::search_context\`。`

/** MCP / 扩展工具硬规则（compact 后单独重申，对齐 Grok system_reminder）。 */
export const MCP_TOOL_USAGE_RULES = `## MCP / 扩展工具规则
- 调用扩展（非内置）工具前：必须先 \`tool::search\`，再 \`tool::load\` 加载 schema，然后才能 function-call。
- **禁止**猜测扩展工具参数名；**禁止**对内置工具使用 search/load。
- 内置工具已在本轮 tools[] 中，直接 function-call。`

/**
 * Grok 式 post-compact `system_reminder`（对齐 xai-grok-shell `to_system_reminder_inner`）：
 * 独立 synthetic user，重钉「目录/扩展规则」；完整人格与内置 tool_calling 仍靠每轮 system（Grok 的 system 也不进 compact）。
 */
export function buildPostCompactSystemReminder(opts: {
  registry: ToolRegistry
  toolSurface: RunToolSurface
}): string {
  log.debug({ event: 'prompt.build_reminder' }, 'build post-compact system reminder')
  const skillsSection = [
    '## Available Skills',
    '- 下列为当前可用能力**目录**（压缩后重注入）。这不是 XML/skill 协议；真正调用只能走 function-call。',
    '- 完整 schema：内置已在 tools[]；扩展须 tool::search → tool::load，勿臆造参数。',
    formatBuiltinToolsCatalog(opts.registry, opts.toolSurface)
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
