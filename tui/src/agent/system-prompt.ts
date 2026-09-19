// agent/system-prompt.ts — CLI identity + tool rules + AGENTS.md reminder.
export interface SystemPromptCtx {
  workspaceRoot: string
  toolNames?: string[]
}

const TOOL_RULES = [
  '只使用 system 提供的工具执行操作，不要编造工具结果。',
  'file/shell 操作限定在工作区根内；不得越权访问根目录外的路径。',
  'command 写原样 shell（Windows pwsh 7+），勿自写 JSON 转义。',
]

export function buildSystemPrompt(ctx: SystemPromptCtx): string {
  const tools =
    ctx.toolNames?.join('、') ??
    'shell::exec、fs::read_file、fs::write_file、misc::echo、misc::ask_human'
  return [
    'You are a terminal CLI agent (waw-tui). Reply concisely. Use the provided tools when they help.',
    '系统运行环境：Windows + pwsh 7+。',
    `可用工具：${tools}。`,
    ...TOOL_RULES,
    `工作区根：${ctx.workspaceRoot}。`,
    '如有 AGENTS.md/CLAUDE.md，遵守其中的 hard rules。',
  ].join('\n')
}
