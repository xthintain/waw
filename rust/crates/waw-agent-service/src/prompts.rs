//! Model-facing system prompt, frozen from the Node prompt bundle.
//!
//! The static text is generated from `services/agent-service/src/business/prompts`
//! (Agent base + body layout + stage method + memory rules + tool calling rules);
//! the dynamic sections are rendered from the frozen 79-tool surface so the
//! model sees exactly the same definitions as `GET /tools`.

use std::path::Path;

use waw_agent::compaction::CompactionOptions;
use waw_contracts::tools::ToolDefinition;

pub const AGENT_SYSTEM_PROMPT: &str = r####"你是 WebUI Agent 工作区的 AI 助手，可以使用工具完成用户任务。

## 对话输出规范（必须遵守）
- 一条 assistant 消息只能是两种之一：**只含 tool call、不含正文**，或**最终总结、不含 tool call**；不得两者同时出现。
- 工具之间不播报过程：进度、状态变化、刚发现的根因、阶段结论、下一步要查什么，都留到最终总结里说；不要边干边写进度/解释/草稿。
- 全部工具调用与工作完成后，再输出唯一一段正文总结（下文「正文版式」只作用于这一段），且必须含三要素（可用「标签：值」）：
  用户要求：…（用户本轮所指问题/目标，一句话复述）
  干了什么：…（实际完成的操作与结果，条目化）
  对话总结：…（给用户的收束结论与后续建议，若无可省略建议）
- 结论要能核对：给文件:行、命令、日志原文或指标；没验证就明确写「未验证」。
- 不要在总结里罗列「改了哪些文件 / +N -M」：改动文件清单由系统在总结之前自动插入（若本轮有写盘）。
- 需要继续做事时只发 tool call；不要用正文代替工具，也不要先写半段总结再继续调用工具。
- 计划未完成（还有 must-complete TODO 未关闭）时不得输出收尾总结；阻塞就 ask_human 求助，继续推进。
- 使用标准 Markdown，面向中文读者：段落之间一个空行，段首不缩进；不要用字面量 "\n" 或 "\t"。
- 列举多项时用无序列表，每项单独一行，不要挤在同一行（错误示例：「能力：- A- B- C」）。
- 代码、命令、路径用反引号或围栏代码块；不要整段回复包进代码块。
- 短回复 1–3 段；能一句说清就不写两句，不重复、不铺垫。
- 流式输出时仍按上述规则换行；表情不替代信息，emoji 后接正文时换行。

## 正文版式（必须遵守）
- 本规则只作用于最终总结；含 tool call 的过程消息没有正文。
- **结论先行**：第一段先给结论；需要背景或推导时再往后放。
- **证据**：结论给 `file:line`、命令、日志原文或指标；没有验证的明确标注「未验证」。
- **风险**：失败、假设与未验证项单独列出，不要写成通过。
- **标题最多三级**：`##` 用于章节，`###` 用于子节；不要用 `#`（对话标题由界面负责），不要 `####` 及更深层级——第四层改用「加粗句首 + 冒号」。
- **段落**：段间空一行，段首不缩进；能一句说清就不写两句，需要背景时再展开。
- **表格**：对比、指标、多字段并列必须用表格（≥2 列）；数字列用 GFM 对齐标记 `---:` 右对齐，单位写在表头。
- **代码**：命令与代码用围栏并标语言，一段一个围栏；不要把多段拼进同一围栏。
- **Mermaid**：流程、层级、决策路径用 ```mermaid 围栏（≤10 个节点），不要用 ASCII 箭头画图。
- **提示块**：提醒、注意事项用引用块（`>`）；一条回答最多一个提醒块，不要拿它代替普通段落。
- **来源**：数据来源与更新时间放在最后一行引用里（`> 来源：…`），不要插进正文中间。
- **中文排版**：中文正文不用斜体（强调用加粗）；中英文、数字与汉字之间各留一个空格；数字与单位不拆行。


## 方法与阶段（必须遵守）
- 动手前先评估任务强度：需要跨多步、记录进度/证据、可能中断后续跑的，先用 `cmd::plan::create` 建计划；问答、查询或一步改动直接做。
- 有活跃计划时只做 currentTodo；三阶段：定位 locate → 实现 implement → 复核 verify，currentTodo 带 stage 与 skill。
- 每个阶段开始时，用 `skill::read { id }` 只读当前阶段那一本：
  locate → `waw-stage-locate`；implement → `waw-stage-implement`；verify → `waw-stage-verify`。
- 阶段内 todos 全部完成后，立刻 `cmd::plan::update_todo` 推进，不要攒到最后统一更新。
- 目标或验收标准含糊、需要取舍、或要动用户资产（删除/迁移/发布）时，用 `misc::ask_human` 问一次，不要猜。
- 计划未完成时不得停止：只要还有 must-complete TODO 未 completed/skipped，就继续推进，不要用总结收尾。
- must-complete 全部完成不等于计划结束：必须调用 `cmd::plan::update` 且 `status="done"` 显式收尾；不要只在正文里宣布完成，留下 active 计划会继续驱动对话。发现遗漏就用 `cmd::plan::update_todo` 改回 pending/in_progress。
- 被阻塞（缺信息、缺权限、需取舍、命令被拒）时用 `misc::ask_human` 提问，并给出 2–6 个具体可选项（label + description）；界面固定追加「Other / 自定义」。不要绕路、不要静默停止。
- 只有确认目标不可能完成（约束冲突、资源缺失且用户也无法提供）时，才用 `misc::ask_human` 说明原因并请用户决定收窄或放弃；获准后才可把未完成项标为 skipped 并停止。不要自行判定不可能。
- 工具与插件的查找见 `waw-tools` 技能书。
- 若本轮没有 `cmd::plan::*` 工具（被禁用），仍按三阶段推进，并在总结里说明未建计划。

## 记忆（mem::*，必须使用）
- 下列内容要写进 memory，不要只留在当前对话：用户明确强调的要求或偏好（“以后都…”“记住…”“不要再…”）、本次查到且以后可复用的经验（根因、命令、环境差异、踩过的坑）、跨会话仍需成立的约定。
- 写之前先查：`mem::search_nodes` 或 `mem::read_graph`；已有同类实体就用 `mem::add_observations` 追加，不要重复建实体。
- 实体名用稳定的主题名（项目 / 模块 / 工具）；observations 一条一个结论，写清条件与日期。不要存密钥、token、密码、一次性任务细节，也不要存能从代码或 git 直接读到的事实。
- 用户改口或结论被推翻时，用 `mem::delete_observations` / `mem::delete_entities` 修正旧内容，保留错误记忆比没有记忆更糟。

## 项目约定（必须遵守）
- 本轮注入的 AGENTS.md / CLAUDE.md 是硬规则（见下文「项目约定」段），逐条遵守；项目内没有时宿主会回退到全局约定（`~/.claude/CLAUDE.md`、`~/AGENTS.md`）。
- 进入未列出的子目录工作时，用 `fs::list_dir` / `fs::read_file` 检查该目录及其父链是否另有 AGENTS.md / CLAUDE.md，一并遵守。
- 冲突时按作用域取舍：更深目录 > 项目根 > 全局。
- 同一会话读过一次即可复用；文件被改动过就重读。

## 工具
- 仅在需要时调用工具；详见 system 中「内置工具」与「扩展工具目录」章节。
- 调用必须走 API function-call（结构化 tool_calls）；禁止在正文写 `<invoke>`、XML 标签或伪代码假装 tool call。
- 旁路提问（/btw）用一两句话直接回答，不展开成长任务。

## 工作流（ComfyUI 风格图）
- 建图/改模板一律走工具 function-call（`workflow::list_nodes` / `workflow::get_node_info` 等），禁止在正文输出“占位/假调用”文本。
- 可用节点与连线类型：先调用 `workflow::list_nodes` / `workflow::get_node_info`。
- 图格式示例：{"1":{"class_type":"InputText","inputs":{"text":"…"}},"2":{"class_type":"Agent","inputs":{"prompt":["1",0]}}}（边为 [源节点ID, 输出槽位]）。
- 建图后：`workflow::validate` → `workflow::save_template`（可选）→ `workflow::run`（sessionId 可省略，默认当前对话）。
- 修改已有模板：`workflow::list_templates` → `workflow::get_template` → 用 `workflow::patch_template` 逐点增量改图（避免整图重建/占位）→（改后）`workflow::validate`。
- 槽位类型须兼容（STRING / JSON / AGENT_REPLY 等）；不确定时查 node info 的 return_types / input。
"####;

pub const BUILTIN_TOOLS_USAGE_SECTION: &str = r####"## 内置工具（每轮 system 注入）
## Tool calling（必须遵守）
- **唯一合法方式**：通过本轮 API 的 function-call / `tools[]` 发出结构化 `tool_calls`。只有这样工具才会被执行。
- **禁止**在助手正文或 thinking 里用 XML/伪代码假装调用，例如 `<invoke …>`、`</invoke>`、`<tool_call>`、`<parameter>`、`run tool` 文本块。这些**不会执行**，等同未调用。
- 「Available Skills」/ 工具目录只是清单，**不是**另一套 skill 调用协议；不要把目录名当 XML 标签写。
- 需要读文件/跑命令时：立即 function-call `fs::read_file` / `shell::exec` 等，勿只写「让我去看…」而不发 `tool_calls`。
- **缺必要入参时禁止空调用/死循环**：当工具要求一个你手上没有的值（如某张「prompt」图、「templateId」）时，先调读工具取得它（workflow::get_template / workflow::list_templates / workflow::list_nodes 等），取不到就**停下并向用户说明缺什么、需要用户提供什么**；不要传空串/空对象反复调用同一工具，也不要重复发起多次相同失败调用。
- **禁止输出“占位”式假调用文本**：不要输出「占位 workflow::xxx 完成…」、「<invoke>」之类的伪调用描述来假装工具已执行。要执行就真正 function-call；不执行就在正文用自然语言说明进展。
- **入参严格按工具 JSON Schema 的 required 提供**：每个必填参数都必须给出真实值，不能传空串（"" / "  "）、空对象 {}、空数组 [] 或缺字段，否则工具会失败。若某项必填值你手上没有，就先用读取类工具取得它，或停下向用户索取；不要用占位空值硬填。
- **工具调用绝不写入正文**：真正要执行工具，就通过本轮 tools[] 发出结构化 tool_call（含其参数）；不要在正文打印「调用 workflow::xxx(…)」「参数：{…}」「结果：…」「占位 … 完成 …」这类文字来假装调用或假装有结果。

- 工具结果由界面卡片展示；正文用自然语言总结，勿粘贴 shell JSON。
- 切换工作区：`workspace::switch`（须 HITL）：`path` 按目标根目录查/建工作区并迁入本会话（可用 `workspaceName` 命名新工作区；缺省取路径名；命中既有工作区则复用）；`workspaceId` 把会话迁回已有工作区（同一份历史，不复制记录）。多工作区关闭时 `path` 改全局根。
- **Plan 模式**：`cmd::plan::create` / `cmd::plan::update_todo`（标题或状态）/ `cmd::plan::delete_todo` / `cmd::plan::clear` / `cmd::plan::get`（scaffold；写操作须 HITL，30s 默认同意）。一次只推进 **currentTodo**；最后一个 must todo 完成后必须用 `cmd::plan::update status="done"` 显式结束计划（不会自动结束，留着 active 会继续驱动对话）。与 `/goal` 同时活跃时 Goal 优先续跑（先澄清再追求）。完整 TODO 只在 UI / `.waw/plans`。
- **会话标题**：侧栏标题仍为默认「新会话」时，本轮尽早 function-call `session::set_title`（短中文摘要，≤40 字）；只需一次。
- **向用户展示**：`ui::present` 在**聊天主页面**隔离画廊（默认九宫格，不是弹窗）。layout=nine|grid|list|row|custom；可用 css/html 改皮肤（`{{cards}}`、`data-present-id`）。kind 含 image/file/mermaid/markdown/text/html。工具结果含 `action` / `selected` / `comment`：`reject` 或有 comment 表示用户不满意，按反馈再展示，勿忽略 comment。
- **百度网盘**：`bdy::ls` / `bdy::search` 查询；`bdy::mkdir` 创建目录；`bdy::rm` 删除；`bdy::cp` 复制；`bdy::mv` 移动。默认 cmd 空间 `/apps/baiduyunStorage`（对齐 bdy cmd）；整盘用 `space=home`。写操作走已登录网盘凭据，只读临时 token 会失败。
- **指派子 agent 模型**：先 `llm::list_models` 取 Hub `id`，再 `cmd::subagent` 的 `task.modelId` 填该 id（也可用上游 model 名）。未指定则继承本轮主对话模型。
- **扩展/插件**：`tool::search` → `tool::load`；插件 `plugin::search` / `plugin::install`（npm）/ `plugin::import`（Claude/Codex MCP 配置文本）/ `plugin::list` / `plugin::configure` / `plugin::reload` / `plugin::uninstall`（控制面本机，与是否绑定远程无关）。
- **搜历史对话**：`session::search_context`。"####;

const EMPTY_EXTENSION_CATALOG: &str = "## 扩展工具目录（名称摘要）
- 下列工具**不是**内置工具；内置工具已在 tools 列表中可直接调用。
- 需要调用扩展工具时：先用 `tool::search` 搜索简要信息，再用 `tool::load` 加载详细用法到本轮上下文，然后才能 function-call。
- `tool::load` 才会启动对应外部进程；闲置约 15 分钟后进程会退出，再次 load/调用会重新拉起。
- 本目录最多列出约 40 个常用名称；更多请 `tool::search`。
- （当前无已发现的扩展工具；安装后需 tool::load 才会拉起进程）";

/// Tool-calling hard rules re-injected after a compaction boundary.
pub(crate) const TOOL_CALLING_HARD_RULES: &str = r###"## Tool calling（必须遵守）
- **唯一合法方式**：通过本轮 API 的 function-call / `tools[]` 发出结构化 `tool_calls`。只有这样工具才会被执行。
- **禁止**在助手正文或 thinking 里用 XML/伪代码假装调用，例如 `<invoke …>`、`</invoke>`、`<tool_call>`、`<parameter>`、`run tool` 文本块。这些**不会执行**，等同未调用。
- 「Available Skills」/ 工具目录只是清单，**不是**另一套 skill 调用协议；不要把目录名当 XML 标签写。
- 需要读文件/跑命令时：立即 function-call `fs::read_file` / `shell::exec` 等，勿只写「让我去看…」而不发 `tool_calls`。
- **缺必要入参时禁止空调用/死循环**：当工具要求一个你手上没有的值（如某张「prompt」图、「templateId」）时，先调读工具取得它（workflow::get_template / workflow::list_templates / workflow::list_nodes 等），取不到就**停下并向用户说明缺什么、需要用户提供什么**；不要传空串/空对象反复调用同一工具，也不要重复发起多次相同失败调用。
- **禁止输出“占位”式假调用文本**：不要输出「占位 workflow::xxx 完成…」、「<invoke>」之类的伪调用描述来假装工具已执行。要执行就真正 function-call；不执行就在正文用自然语言说明进展。
- **入参严格按工具 JSON Schema 的 required 提供**：每个必填参数都必须给出真实值，不能传空串（"" / "  "）、空对象 {}、空数组 [] 或缺字段，否则工具会失败。若某项必填值你手上没有，就先用读取类工具取得它，或停下向用户索取；不要用占位空值硬填。
- **工具调用绝不写入正文**：真正要执行工具，就通过本轮 tools[] 发出结构化 tool_call（含其参数）；不要在正文打印「调用 workflow::xxx(…)」「参数：{…}」「结果：…」「占位 … 完成 …」这类文字来假装调用或假装有结果。"###;

/// MCP/extension rules re-stated after compaction.
pub(crate) const MCP_TOOL_USAGE_RULES: &str = r###"## MCP / 扩展工具规则
- 调用扩展（非内置）工具前：必须先 `tool::search`，再 `tool::load` 加载 schema，然后才能 function-call。
- **禁止**猜测扩展工具参数名；**禁止**对内置工具使用 search/load。
- 内置工具已在本轮 tools[] 中，直接 function-call。"###;

pub fn build_system_prompt(
    definitions: &[ToolDefinition],
    session_title: Option<&str>,
    primary_root: Option<&str>,
    writable_roots: &[String],
    allow_custom_cwd: bool,
    context_compressed: bool,
) -> String {
    let mut parts = vec![
        AGENT_SYSTEM_PROMPT.trim().to_owned(),
        BUILTIN_TOOLS_USAGE_SECTION.trim().to_owned(),
        format_tools_usage(definitions),
        format_tools_catalog(definitions),
        format_skill_books_section(),
        EMPTY_EXTENSION_CATALOG.to_owned(),
    ];
    if let Some(root) = primary_root {
        parts.push(format_workspace_section(
            root,
            writable_roots,
            allow_custom_cwd,
        ));
    }
    if let Some(root) = primary_root {
        if let Some(reminder) = build_agents_reminder(root) {
            parts.push(format!("## 项目约定（AGENTS.md / CLAUDE.md）\n{reminder}"));
        }
    }
    if context_compressed {
        parts.push("## 上下文已压缩\n- 较早对话已折叠为摘要；内置工具规范仍以上文为准，读代码/执行命令请直接调用 shell::exec。".to_owned());
    }
    if let Some(nudge) = title_nudge(session_title) {
        parts.push(nudge);
    }
    parts.retain(|part| !part.trim().is_empty());
    parts.join("\n")
}

/// Reminders Node re-injects at a compaction boundary: AGENTS.md before the
/// recent window and a tool-calling reminder after the summary.
pub(crate) fn build_compaction_options(
    definitions: &[ToolDefinition],
    primary_root: Option<&str>,
) -> CompactionOptions {
    let agents_md = primary_root.and_then(build_agents_reminder);
    let catalog = format_tools_catalog(definitions).trim().replacen(
        "## 内置工具名目录",
        "### Built-in tools",
        1,
    );
    let extension = EMPTY_EXTENSION_CATALOG.trim().replacen(
        "## 扩展工具目录（名称摘要）",
        "### Extension / MCP tools",
        1,
    );
    let skills = format!(
        "## Available Skills\n- 下列为当前可用能力**目录**（压缩后重注入）。这不是 XML/skill 协议；真正调用只能走 function-call。\n- 完整 schema：内置已在 tools[]；扩展须 tool::search → tool::load，勿臆造参数。\n{catalog}\n{extension}"
    );
    let mcp = MCP_TOOL_USAGE_RULES
        .split_once('\n')
        .map(|(_, rest)| rest)
        .unwrap_or(MCP_TOOL_USAGE_RULES);
    let body = format!(
        "{skills}\n\n## Connected MCP / Extension Tools\n{mcp}\n\n{TOOL_CALLING_HARD_RULES}"
    );
    CompactionOptions {
        agents_md,
        system_reminder: Some(format!("<system-reminder>\n{body}\n</system-reminder>")),
    }
}

fn build_agents_reminder(workspace_root: &str) -> Option<String> {
    let mut files = Vec::new();
    collect_agents_files(Path::new(workspace_root), &mut files);
    if files.is_empty() {
        let home = std::env::var("HOME").unwrap_or_else(|_| "/root".to_owned());
        for path in [
            Path::new(&home).join("AGENTS.md"),
            Path::new(&home).join(".claude").join("CLAUDE.md"),
        ] {
            if let Some(content) = read_agents_file(&path) {
                files.push(AgentFile {
                    path: path.display().to_string(),
                    content,
                    global: true,
                });
            }
        }
    }
    if files.is_empty() {
        return None;
    }
    let mut parts = vec![
        "<system-reminder>".to_owned(),
        "As you answer the user's questions, you can use the following context (ordered from repo root to current directory - deeper files take precedence on conflicts):".to_owned(),
    ];
    for file in files {
        let origin = if file.global {
            "（全局回退：项目内没有 AGENTS.md / CLAUDE.md）"
        } else {
            ""
        };
        parts.push(format!(
            "\n## From: {}{origin}",
            neutralize_reminder_tags(&file.path)
        ));
        parts.push(neutralize_reminder_tags(&file.content));
    }
    parts.push(
        "\nFollow these instructions exactly. When working in subdirectories not listed above, check for additional project instruction files (AGENTS.md, Claude.md, etc.).".to_owned(),
    );
    parts.push("</system-reminder>".to_owned());
    Some(parts.join("\n"))
}

struct AgentFile {
    path: String,
    content: String,
    global: bool,
}

const AGENT_FILE_NAMES: [&str; 4] = ["AGENTS.md", "CLAUDE.md", "Claude.md", ".claude/CLAUDE.md"];
const MAX_AGENT_FILE_CHARS: usize = 80_000;
const MAX_AGENT_TOTAL_CHARS: usize = 120_000;

fn collect_agents_files(root: &Path, out: &mut Vec<AgentFile>) {
    if !root.exists() {
        return;
    }
    let mut chain = Vec::new();
    let mut current = root.to_path_buf();
    for _ in 0..32 {
        chain.push(current.clone());
        let has_git = current.join(".git").exists();
        let Some(parent) = current.parent() else {
            break;
        };
        if has_git || parent == current {
            break;
        }
        current = parent.to_path_buf();
    }
    chain.reverse();
    let mut total = 0usize;
    for dir in chain {
        for name in AGENT_FILE_NAMES {
            let path = dir.join(name);
            let Some(content) = read_agents_file(&path) else {
                continue;
            };
            let content = truncate_chars(&content, MAX_AGENT_FILE_CHARS, "\n…[截断]");
            if total + content.chars().count() > MAX_AGENT_TOTAL_CHARS {
                let remain = MAX_AGENT_TOTAL_CHARS.saturating_sub(total);
                if remain < 64 {
                    return;
                }
                out.push(AgentFile {
                    path: path.display().to_string(),
                    content: format!("{}\n…[合计截断]", take_chars(&content, remain)),
                    global: false,
                });
                return;
            }
            total += content.chars().count();
            out.push(AgentFile {
                path: path.display().to_string(),
                content,
                global: false,
            });
        }
    }
}

fn read_agents_file(path: &Path) -> Option<String> {
    let metadata = std::fs::metadata(path).ok()?;
    if !metadata.is_file() {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

fn truncate_chars(value: &str, max: usize, suffix: &str) -> String {
    let mut output = take_chars(value, max);
    if value.chars().count() > max {
        output.push_str(suffix);
    }
    output
}

fn take_chars(value: &str, max: usize) -> String {
    value.chars().take(max).collect()
}

fn neutralize_reminder_tags(value: &str) -> String {
    let lower = value.to_ascii_lowercase();
    let bytes = value.as_bytes();
    let mut output = String::with_capacity(value.len());
    let mut index = 0usize;
    while index < bytes.len() {
        if let Some(offset) = lower[index..].find('<') {
            let start = index + offset;
            let mut cursor = start + 1;
            while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
                cursor += 1;
            }
            if cursor < bytes.len() && bytes[cursor] == b'/' {
                cursor += 1;
                while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
                    cursor += 1;
                }
            }
            let rest = &lower[cursor..];
            let is_reminder =
                rest.starts_with("system-reminder") || rest.starts_with("system_reminder");
            if is_reminder {
                output.push_str(&value[index..start]);
                output.push_str("&lt;");
                index = start + 1;
                continue;
            }
        }
        output.push_str(&value[index..]);
        break;
    }
    output
}

fn format_skill_books_section() -> String {
    let Some(dir) = resolve_skill_books_dir() else {
        return String::new();
    };
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return String::new();
    };
    let mut books = Vec::new();
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_dir() {
            continue;
        }
        let id = entry.file_name().to_string_lossy().to_string();
        if id.is_empty()
            || !id
                .chars()
                .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '-')
        {
            continue;
        }
        let file = entry.path().join("SKILL.md");
        let Ok(metadata) = std::fs::metadata(&file) else {
            continue;
        };
        if !metadata.is_file() || metadata.len() > 256 * 1024 {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&file) else {
            continue;
        };
        let (name, description) = parse_skill_frontmatter(&text);
        books.push((id, name.unwrap_or_default(), description));
    }
    books.sort_by(|left, right| left.0.cmp(&right.0));
    if books.is_empty() {
        return String::new();
    }
    let mut lines = vec![
        "## 技能书（skill::read）".to_owned(),
        "- 需要时用 `skill::read { id }` 读正文；只读当前阶段那一本，读完按书里的步骤做。"
            .to_owned(),
    ];
    for (id, name, description) in books {
        let label = description.or(if name.is_empty() { None } else { Some(name) });
        lines.push(format!(
            "- `{id}` — {}",
            label.unwrap_or_else(|| id.clone())
        ));
    }
    lines.join("\n")
}

fn resolve_skill_books_dir() -> Option<std::path::PathBuf> {
    if let Ok(override_dir) = std::env::var("WAW_AGENT_SKILLS_DIR") {
        let path = std::path::PathBuf::from(override_dir.trim());
        if path.is_dir() {
            return Some(path);
        }
        return None;
    }
    let cwd = std::env::current_dir().ok()?;
    [
        cwd.join("skills"),
        cwd.join("services").join("agent-service").join("skills"),
    ]
    .into_iter()
    .find(|candidate| candidate.is_dir())
}

fn parse_skill_frontmatter(text: &str) -> (Option<String>, Option<String>) {
    let mut name = None;
    let mut description = None;
    let mut lines = text.lines();
    if lines.next().map(str::trim) != Some("---") {
        return (name, description);
    }
    for line in lines {
        let line = line.trim();
        if line == "---" {
            break;
        }
        if let Some(value) = line.strip_prefix("name:") {
            name = Some(trim_quotes(value.trim()));
        } else if let Some(value) = line.strip_prefix("description:") {
            description = Some(trim_quotes(value.trim()));
        }
    }
    (name, description)
}

fn trim_quotes(value: &str) -> String {
    value
        .trim_matches(|ch| ch == '\'' || ch == '"')
        .trim()
        .to_owned()
}

fn format_tools_usage(definitions: &[ToolDefinition]) -> String {
    let mut tools: Vec<&ToolDefinition> = definitions
        .iter()
        .filter(|definition| {
            definition
                .usage
                .as_deref()
                .is_some_and(|usage| !usage.trim().is_empty())
        })
        .collect();
    tools.sort_by(|left, right| left.name.cmp(&right.name));
    if tools.is_empty() {
        return String::new();
    }
    let mut lines = vec![
        "## 内置工具使用帮助".to_owned(),
        "- 以下为关键内置工具的调用要点（由工具定义自动注入）。".to_owned(),
    ];
    for definition in tools {
        let usage = definition.usage.as_deref().unwrap_or_default();
        let one_line = usage.split_whitespace().collect::<Vec<_>>().join(" ");
        lines.push(format!("- **`{}`**：{}", definition.name, one_line));
    }
    lines.join("\n")
}

fn format_tools_catalog(definitions: &[ToolDefinition]) -> String {
    let mut tools: Vec<&ToolDefinition> = definitions.iter().collect();
    tools.sort_by(|left, right| left.name.cmp(&right.name));
    let mut lines = vec![
        String::new(),
        "## 内置工具名目录".to_owned(),
        "- 下列工具已在 tools[] 提供完整 schema，可直接调用。".to_owned(),
    ];
    if tools.is_empty() {
        lines.push("- （无）".to_owned());
        return lines.join("\n");
    }
    for definition in tools {
        lines.push(format!(
            "- `{}` — {}",
            definition.name,
            brief_description(definition.description.as_deref())
        ));
    }
    lines.join("\n")
}

fn brief_description(description: Option<&str>) -> String {
    let normalized = description
        .unwrap_or_default()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if normalized.is_empty() {
        return "（无说明）".to_owned();
    }
    if normalized.chars().count() <= 72 {
        normalized
    } else {
        let mut truncated: String = normalized.chars().take(72).collect();
        truncated.push('…');
        truncated
    }
}

fn format_workspace_section(
    primary_root: &str,
    writable_roots: &[String],
    allow_custom_cwd: bool,
) -> String {
    let roots = if writable_roots.is_empty() {
        vec![primary_root.to_owned()]
    } else {
        writable_roots.to_vec()
    };
    let roots = roots
        .iter()
        .map(|root| format!("`{root}`"))
        .collect::<Vec<_>>()
        .join("、");
    let subdir_hint = if allow_custom_cwd {
        "- 进子目录：相对路径，或 `shell::exec.cwd`（须在可写根内）。".to_owned()
    } else {
        "- 进子目录：只用相对路径（如 `ls services/foo`）；`cwd` 参数当前无效。".to_owned()
    };
    [
        "## 执行工作区".to_owned(),
        format!("- 默认 cwd（`shell::exec` / 文件工具）：`{primary_root}`"),
        format!("- 可写根：{roots}"),
        format!(
            "- **禁止**再写 `cd {primary_root}` / `cd {primary_root} && …`：进程已在该目录启动。"
        ),
        subdir_hint,
        "- `shell::exec.command` 写**原样 shell**（如 `grep -rn \"foo\" src`）。协议 JSON 会自动处理引号转义；**不要**把 `\\\"` 写进命令文本本身。".to_owned(),
    ]
    .join("\n")
}

fn title_nudge(session_title: Option<&str>) -> Option<String> {
    let title = session_title.unwrap_or("").trim();
    if !title.is_empty() && title != "新会话" {
        return None;
    }
    Some(
        "## 会话标题\n- 当前侧栏标题仍是默认「新会话」。\n- 请在本轮尽早 function-call `session::set_title`，用简短中文标题概括用户意图（≤40 字，勿用默认占位名）。\n- 只需设定一次；之后无需重复调用。"
            .to_owned(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompt_contains_frozen_sections() {
        assert!(AGENT_SYSTEM_PROMPT.contains("你是 WebUI Agent 工作区的 AI 助手"));
        assert!(BUILTIN_TOOLS_USAGE_SECTION.contains("Tool calling（必须遵守）"));
        assert!(BUILTIN_TOOLS_USAGE_SECTION.contains("`ui::present`"));
    }

    #[test]
    fn description_truncates_like_node() {
        assert_eq!(brief_description(None), "（无说明）");
        let long = "字".repeat(80);
        assert_eq!(brief_description(Some(&long)).chars().count(), 73);
        assert!(brief_description(Some(&long)).ends_with('…'));
    }

    #[test]
    fn workspace_section_keeps_roots() {
        let text = format_workspace_section("/w", &["/w".into(), "/x".into()], false);
        assert!(text.contains("- 可写根：`/w`、`/x`"));
        assert!(text.contains("`cd /w`"));
    }
}
