// agent/composition.ts — wire registry + tools + llm + surface + executor into a runnable kernel.
import type { AppConfig } from '../config/index.js'
import { resolveLlm } from './llm.js'
import { ToolRegistry } from './tool-registry.js'
import { RunToolSurface } from './tool-surface.js'
import { ToolExecutor } from './tool-executor.js'
import { registerShellExecTool } from './tools/shell-exec.js'
import { registerFsReadFileTool } from './tools/fs-read-file.js'
import { registerFsWriteFileTool } from './tools/fs-write-file.js'
import { registerEchoTool } from './tools/echo.js'
import { registerAskHumanTool } from './tools/ask-human.js'
import { buildSystemPrompt } from './system-prompt.js'
import { collectAgentsMd } from './agents-md.js'
import { runAgent } from './runner.js'
import type { RunParams, OpenAiTool } from './types.js'
import type { AgentEvent } from '../feed/events.js'

export interface KernelComposition {
  registry: ToolRegistry
  surface: RunToolSurface
  executor: ToolExecutor
  toolsOpenAi(): OpenAiTool[]
  run(
    runParams: Omit<RunParams, 'workspaceRoot' | 'systemPrompt' | 'tools'>,
  ): AsyncIterable<AgentEvent>
}

export function createComposition(
  config: AppConfig,
  opts: {
    /** Live reasoning effort (runtime-switchable from the TUI). */
    reasoningEffort?: () => AppConfig['llm']['reasoningEffort']
  } = {},
): KernelComposition {
  const registry = new ToolRegistry()
  const surface = new RunToolSurface(registry)
  const executor = new ToolExecutor(registry, surface)
  const llm = resolveLlm(config, opts.reasoningEffort)

  registerShellExecTool(registry, config.shellPolicy)
  registerFsReadFileTool(registry, config.workspaceRoot)
  registerFsWriteFileTool(registry, config.workspaceRoot)
  registerEchoTool(registry)
  registerAskHumanTool(registry)

  const md = collectAgentsMd(config.workspaceRoot)
  const mdBlock = md.map((d) => `### ${d.path}\n${d.content}`).join('\n\n')
  const systemPrompt = buildSystemPrompt({ workspaceRoot: config.workspaceRoot })
  const finalPrompt = mdBlock
    ? `${systemPrompt}\n\n## AGENTS.md / CLAUDE.md\n${mdBlock}`
    : systemPrompt
  const contextTokens = config.llm.contextTokens

  return {
    registry,
    surface,
    executor,
    toolsOpenAi: () => surface.toOpenAiTools(),
    run(runParams) {
      return runAgent(
        {
          ...runParams,
          workspaceRoot: config.workspaceRoot,
          systemPrompt: finalPrompt,
          tools: () => surface.toOpenAiTools(),
        },
        {
          llm,
          executor,
          workspaceRoot: config.workspaceRoot,
          systemPrompt: finalPrompt,
          contextTokens,
        },
      )
    },
  }
}
