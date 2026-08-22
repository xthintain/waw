/** 把本轮真实默认 cwd 写进 shell_exec 的 tools[] 描述，避免模型看不见具体路径仍乱 cd。 */
import type { OpenAiTool } from './tool-registry'

export function annotateShellExecTools(
  tools: OpenAiTool[],
  opts: { defaultCwd: string; allowCustomCwd: boolean },
): OpenAiTool[] {
  const cwd = opts.defaultCwd.trim()
  if (!cwd) return tools

  const subdirHint = opts.allowCustomCwd
    ? '进子目录：用相对路径，或传 cwd 参数（须在可写根内）。'
    : '进子目录：只用相对路径（如 `ls dist` / `grep -rn foo src`）；当前策略忽略 cwd 参数。'

  return tools.map((t) => {
    if (t.function.name !== 'shell::exec') return t
    const props = { ...(t.function.parameters.properties ?? {}) }
    const commandProp = props.command
    props.command = {
      ...(typeof commandProp === 'object' && commandProp ? commandProp : { type: 'string' }),
      type: 'string',
      description: `原样 shell。进程已在 \`${cwd}\` 启动——禁止再写 \`cd ${cwd} && …\`。${subdirHint} 勿把 JSON 的 \\" 写进命令。`,
    }
    if (!opts.allowCustomCwd && props.cwd) {
      props.cwd = {
        ...(typeof props.cwd === 'object' && props.cwd ? props.cwd : { type: 'string' }),
        type: 'string',
        description: '当前策略下此参数无效（allowCustomCwd=false）；请用相对路径。',
      }
    }
    return {
      ...t,
      function: {
        ...t.function,
        description: `在 \`${cwd}\` 下执行 shell（已是默认 cwd）。禁止 \`cd ${cwd} && …\`。${subdirHint} command 写原样 shell，勿写 \\"。`,
        parameters: {
          ...t.function.parameters,
          properties: props,
        },
      },
    }
  })
}
