// 复制自 agent-service@8cce5c34 agents/agent-system-prompt.ts + builtin-tools-prompt.ts +
// build-agent-system-prompt.ts（fork 合并裁剪）。
// 剪除：平台/多用户/工作流/present/Plan/会话标题/插件市场语料；扩展工具 search/load 规则。
// CLI 版身份：本机终端 agent + 工具目录自动生成（registry 驱动）+ 工作区注入 + AGENTS.md 注入。
import type { ToolRegistry } from './tools/registry.js'
import { TURN_END_PROTOCOL_SECTION } from './turn-end.js'
import { layerLogger } from '../logging/index.js'

const log = layerLogger('agent-system-prompt', 'run', 'basic')

/** 注入上游 LLM 的系统提示基础段（不含结束契约/工具目录，由 build 拼接）：格式约定 + 工具边界。 */
export const AGENT_SYSTEM_PROMPT = `你是运行在本机终端的 AI agent（CLI），可以使用工具完成用户任务。

## 回复格式（必须遵守）
- 使用标准 Markdown，面向中文读者。
- 段落之间用**一个空行**分隔；不要用字面量 "\\n" 或 "\\t" 表示换行或缩进。
- 不要段首全角空格或 Tab 缩进；列表、标题、代码块按 Markdown 常规语法即可。
- **列举能力/步骤时必须用无序列表，每项单独一行**，列表前空一行、列表后空一行。示例：

  我具备以下能力：

  - **执行命令** — pwsh 等
  - **读写文件** — 工作区内

  有什么我可以帮你的吗？

- 禁止把多个「- 列表项」挤在同一行（错误示例：「能力：- A- B- C」）。
- 短回复 1–3 段即可，避免无意义重复与过长铺垫。
- 代码、命令、路径用反引号或 fenced code block；不要整段回复包进代码块。
- 流式输出时仍须遵守上述换行与列表规则；emoji 后若接正文请换行。

## 工具
- 仅在需要时调用工具；可用工具见本轮 system 的「内置工具名目录」与「内置工具使用帮助」章节。
- 调用必须走 API function-call（结构化 tool_calls）；禁止在正文写 \`<invoke>\`、XML 标签或伪代码假装 tool call——这些不会执行，等同未调用。
- 工具结果由界面卡片展示；正文用自然语言简要总结，不要粘贴原始 JSON / shell 输出。
- 若上一条 side-effect 工具（如 shell 命令命中黑名单）需要确认，等用户答复后再继续。
- 本轮结束须在正文末行单独输出结束契约（见「本轮结束契约」）；没有该行系统不会结束本轮。
`

/** 工具调用硬规则（system 拼接一次）。 */
export const TOOL_CALLING_HARD_RULES = `## Tool calling（必须遵守）
- **唯一合法方式**：通过本轮 API 的 function-call / \`tools[]\` 发出结构化 \`tool_calls\`。只有这样工具才会被执行。
- **禁止**在助手正文或 thinking 里用 XML/伪代码假装调用，例如 \`<invoke …>\`、\`</invoke>\`、\`<parameter>\`、\`run tool\` 文本块。这些**不会执行**，等同未调用。
- 工具目录只是清单，**不是**另一套 skill 调用协议；不要把目录名当 XML 标签写。
- 需要读文件/跑命令时：立即 function-call \`fs::read_file\` / \`shell::exec\` 等，勿只写「让我去看…」而不发 \`tool_calls\`。
- **缺必要入参时禁止空调用/死循环**：当工具要求一个你手上没有的值时，先用读取工具取得它，取不到就**停下向用户说明缺什么**；不要传空串/空对象反复调用同一工具。
- **入参严格按工具 JSON Schema 的 required 提供**：每个必填参数都必须给出真实值，不能传空串（"" / "  "）、空对象 {}、空数组 [] 或缺字段。
- 写文件 / 命令内容一律给原始文本：真实换行、真实引号，直接写原样内容。**不要**自写转义序列（如 \\n、\\"）——工具协议 JSON 会自动处理引号转义。`

function briefDescription(description?: string, max = 72): string {
  const t = (description ?? '').replace(/\s+/g, ' ').trim()
  if (!t) return '（无说明）'
  return t.length <= max ? t : `${t.slice(0, max)}…`
}

/** 从 registry 生成内置工具名目录（随注册表更新，避免手写遗漏）。 */
export function formatBuiltinToolsCatalog(registry: ToolRegistry): string {
  const tools = registry
    .list()
    .filter((d) => d.source === 'builtin' || d.pluginId === 'hub:builtin')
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

/** 注入当前工作区，减少无谓 cd / 错误转义。 */
export function formatWorkspaceExecSection(opts: {
  primaryRoot: string
  writableRoots?: string[]
  allowCustomCwd?: boolean
}): string {
  const roots =
    opts.writableRoots && opts.writableRoots.length > 0 ? opts.writableRoots : [opts.primaryRoot]
  const allowCustom = Boolean(opts.allowCustomCwd)
  const lines = [
    '## 执行工作区',
    `- 默认 cwd（\`shell::exec\` / 文件工具）：\`${opts.primaryRoot}\``,
    `- 可写根：${roots.map((r) => `\`${r}\``).join('、')}`,
    `- **禁止**再写 \`cd ${opts.primaryRoot}\` / \`cd ${opts.primaryRoot} && …\`：进程已在该目录启动。`,
    allowCustom
      ? '- 进子目录：相对路径，或 `shell::exec.cwd`（须在可写根内）。'
      : '- 进子目录：只用相对路径（如 `ls src/foo`）；`cwd` 参数当前无效。',
    '- `shell::exec.command` 写**原样 shell**（如 `Get-ChildItem` / `Select-String -Pattern "foo" src/*`）。协议 JSON 会自动处理引号转义；**不要**把 `\\"` 写进命令文本本身。',
  ]
  return lines.join('\n')
}

export interface BuildSystemPromptOpts {
  registry: ToolRegistry
  /** 当前执行根（shell::exec 默认 cwd） */
  primaryRoot: string
  writableRoots?: string[]
  /** 与 shell 策略一致；影响「能否用 cwd 参数」的提示 */
  allowCustomCwd?: boolean
  /** 全局规则（AGENTS.md/CLAUDE.md）Grok 式 <system-reminder> 文本；每轮注入，非空才加 */
  agentsMdReminder?: string
}

/**
 * 构建单次 run 使用的 systemPrompt。
 * 由 run-controller 在 run 开始时调用一次；runner 每轮 LLM 请求复用同一字符串（不写入 history）。
 */
export function buildSystemPrompt(opts: BuildSystemPromptOpts): string {
  const startedAt = Date.now()
  log.debug({}, 'build agent system prompt start')
  const parts = [
    AGENT_SYSTEM_PROMPT.trim(),
    TURN_END_PROTOCOL_SECTION,
    TOOL_CALLING_HARD_RULES,
    formatBuiltinToolsUsage(opts.registry),
    formatBuiltinToolsCatalog(opts.registry),
    formatWorkspaceExecSection({
      primaryRoot: opts.primaryRoot,
      writableRoots: opts.writableRoots,
      allowCustomCwd: opts.allowCustomCwd,
    }),
  ]
  // 每轮注入全局规则（AGENTS.md/CLAUDE.md），保证规则新鲜且始终可见
  if (opts.agentsMdReminder?.trim()) {
    parts.push('## 全局规则（工作区 AGENTS.md / CLAUDE.md）', opts.agentsMdReminder.trim())
  }
  const result = parts.filter(Boolean).join('\n')
  log.debug({ len: result.length, ms: Date.now() - startedAt }, 'build agent system prompt done')
  return result
}
