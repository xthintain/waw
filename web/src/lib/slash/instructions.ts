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

export function goalUsageMessage(): string {
  return [
    '用法: /goal <目标>',
    '  /goal              查看当前目标',
    '  /goal pause        暂停续跑',
    '  /goal resume       恢复续跑',
    '  /goal clear        清除目标',
    '',
    '目标最长 4000 字符。达成后请调用 update_goal(status:"complete")。',
  ].join('\n')
}

/** 首次设定目标时注入 LLM 的系统提示（续跑由服务端自动注入 continuation 模板） */
export function goalInstruction(objective: string): string {
  return [
    '# /goal — 追求目标',
    '',
    `已设定目标：${objective}`,
    '',
    '直接推进该目标，尽量在本会话内完成，少留手动步骤。',
    '服务端会在每轮结束后自动续跑，直到你调用 update_goal(status:"complete") 或用户 pause/clear。',
    '',
    'TRACKING：拆成具体步骤并逐项完成。',
    'VERIFY：每项改动在真实路径上验证后再继续。',
    '',
    '完成前做 completion audit：对照目标检查交付物/测试/证据，确认无遗漏后再 update_goal。',
    '若 blocked 向用户说明阻塞点，不要误标 complete。',
    '',
    '现在开始。',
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

export function atRefInline(path: string, isDir: boolean): string {
  const kind = isDir ? '文件夹' : '文件'
  return `[${kind}引用: ${path}]`
}
