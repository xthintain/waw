/** 与 Codex CLI goals 对齐的 /goal 指令展开文案 */

export function loopUsageMessage(): string {
  return [
    '用法: /loop [间隔] <提示>',
    '示例: /loop 30m 检查部署状态',
    '示例: /loop 检查部署状态 every hour',
    '',
    '请说明运行频率（如 30m、1 hour、every 2 days）。',
  ].join('\n')
}

export function loopScheduleInstruction(args: string): string {
  return [
    '# /loop — 调度周期性提示',
    '',
    '将下方用户输入转为周期性任务指令。每次触发在独立上下文中执行，提示必须自包含。',
    '',
    '## 编写可独立执行的提示',
    '- 内联路径、分支、检查命令与「健康」判定标准',
    '- 仅返回简短状态摘要',
    '- 给出停止条件：满足时报告并停止循环',
    '',
    '## 解析间隔',
    '从用户输入提取 cadence，转为 `<数字><单位>`（s/m/h/d）；剩余文本为提示。',
    '最小 60 秒。若未给出间隔，询问用户，不要臆造默认值。',
    '',
    '## 行动',
    '1. 根据间隔与提示安排周期性检查（可用 shell sleep 循环 + 监控输出）',
    '2. 立即执行一次提示内容',
    '3. 确认间隔、停止条件、如何手动停止',
    '4. 不要在本轮内重复执行提示正文',
    '',
    '## 输入',
    args,
  ].join('\n')
}

/** 首次设定目标时注入 LLM（澄清阶段；追求轮询由服务端注入） */
export function goalInstruction(objective: string): string {
  return [
    '# /goal — 澄清目标（必须先完成）',
    '',
    `用户原始目标：${objective}`,
    '',
    '当前处于澄清阶段。在用户同意澄清稿之前：禁止开始实现、禁止 cmd::goal::update complete。',
    '1. 必须先调用 cmd::subagent，让子 agent 把目标澄清为可验收口径（范围、成功标准、歧义）。',
    '2. 子 agent 可用 misc::ask_human 询问用户。',
    '3. 拿到澄清稿后调用 cmd::goal::update，status 为 awaiting_confirm，并传入 clarifiedObjective。',
    '4. 然后结束本轮（写出结束契约），等待用户在界面点「同意并开始」或输入 /goal resume。',
  ].join('\n')
}

/**
 * `/init` is a model task, not a host scan dialog.
 *
 * The old panel scanned the host process's local root, which is the wrong tree
 * for a remotely bound conversation. The model's own fs/shell tools always run
 * against the conversation's effective workspace (local or remote), so the
 * instruction asks it to gather the structure itself instead of trusting a
 * possibly unrelated snapshot.
 */
export function initInstruction(scope: string): string {
  const target = scope.trim() || '未指定：先给出目录全貌，再挑 2–3 条主链路深入。'
  return [
    '# /init — 只读认知梳理',
    '',
    `关注范围：${target}`,
    '',
    '请对**当前工作区**做一次只读梳理。',
    '',
    '要求：',
    '- 自己用 fs::list_dir、fs::read_file、shell::exec（rg --files、sed、wc）获取结构与关键文件，',
    '  不要等待或假设宿主扫描结果。',
    '- 只读：不得写文件、改 git、安装依赖或部署。',
    '- 以工具实际给出的工作区根为准（远程会话就在远端），不要切换到别的目录。',
    '- 输出：项目概览、目录分类、核心模块与入口、关键读写点、2–3 条主链路、风险与未验证项。',
    '- 总长控制在 120 行以内；没有读到证据的地方标注「未验证」，不要补全猜测。',
  ].join('\n')
}

export function btwExpanded(question: string): string {
  return [
    '# /btw — 旁路提问（不中断主任务上下文）',
    '',
    '这是用户在本轮之外的附加问题，简短回答即可，不要展开成长任务。',
    '',
    question,
  ].join('\n')
}

export function workflowUsageMessage(): string {
  return [
    '用法: /workflow [子命令]',
    '  /workflow                 打开工作流页',
    '  /workflow list            列出已保存模板',
    '  /workflow status [runId]  查看 Run（默认当前会话活跃 Run）',
    '  /workflow run <模板名|id|{promptJSON}>',
    '                            提交 Run，默认绑定当前对话 session',
    '  /workflow stop [runId]    取消 Run（默认当前会话活跃 Run）',
    '  /workflow save <名称> [{promptJSON}]',
    '                            保存模板；无 JSON 时打开工作流页',
    '',
    '说明：工作流 Run 不支持 pause/resume，取消用 stop。',
  ].join('\n')
}

export function skillInvokeInstruction(name: string, path?: string): string {
  return [
    `# $ — 调用 Skill: ${name}`,
    '',
    path ? `Skill 路径：${path}` : '',
    '读取并遵循该 Skill 的流程与约束，然后执行用户后续意图。',
    '',
    '约束：不要调用 search_plugins 的 loadId/loadRef 仅为响应该 slash。',
    '若相关扩展工具不可见：先 search_tools，再 load_tools 加载详情后调用；内置工具可直接使用。',
  ]
    .filter(Boolean)
    .join('\n')
}

export function mcpInvokeInstruction(name: string, loaded?: boolean): string {
  return [
    `# $ — 使用 MCP: ${name}`,
    '',
    loaded ? '该 MCP 进程已激活；其工具开场可能仅在名称目录中。' : '该 MCP 当前可能尚未激活。',
    '不要调用 search_plugins 的 loadId/loadRef 仅为响应该 slash。',
    '若工具不在当前 tools 列表：用 search_tools 查找，再 load_tools 加载详细用法后调用。',
    '用户意图见后续消息；若本条即为全部输入，询问用户具体要做什么。',
  ].join('\n')
}

export function pluginInvokeInstruction(name: string, loaded?: boolean): string {
  return [
    `# $ — 使用插件: ${name}`,
    '',
    loaded ? '插件进程若已激活，工具可能仅在名称目录中。' : '插件可能尚未激活。',
    '不要调用 search_plugins 的 loadId/loadRef 仅为响应该 slash。',
    '若工具不可见：search_tools → load_tools 后再调用。',
  ].join('\n')
}
