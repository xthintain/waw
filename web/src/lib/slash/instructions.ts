/** 与 grok-build xai-grok-tools-api/slash_commands.rs 对齐的指令展开文案 */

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
  return '用法: /goal <目标>\n设定要持续 pursuit 的目标，直到完成。'
}

export function goalInstruction(objective: string): string {
  return [
    '# /goal — 追求目标',
    '',
    `已设定目标：${objective}`,
    '',
    '直接推进该目标，尽量在本会话内完成用户要求，少留手动步骤。',
    '若对话继续，持续 pursuit 直到完成。',
    '',
    'TRACKING：拆成具体步骤并逐项完成（可用 todo）。',
    'VERIFY：每项改动在真实路径上验证后再继续。',
    '',
    '仅在目标完全达成时声明完成；若同一问题连续 3 次以上失败才声明 blocked。',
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

export function workflowStubMessage(): string {
  return [
    '/workflow — 工作流（预装接口）',
    '',
    '子命令预留：run / pause / resume / stop / save',
    '当前版本尚未实现执行逻辑，请使用 Workflows 页面查看占位。',
  ].join('\n')
}

export function skillInvokeInstruction(name: string, path?: string): string {
  return [
    `# $skill — 调用 Skill: ${name}`,
    '',
    path ? `Skill 路径：${path}` : '',
    '读取并遵循该 Skill 的流程与约束，然后执行用户后续意图。',
  ]
    .filter(Boolean)
    .join('\n')
}

export function atRefInline(path: string, isDir: boolean): string {
  const kind = isDir ? '文件夹' : '文件'
  return `[${kind}引用: ${path}]`
}
