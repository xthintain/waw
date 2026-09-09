// 复制自 agent-service@8cce5c34 cli/stdin-server.ts 装配模板（fork 大幅裁剪）。
// 剪除：stdio JSON-RPC 循环（TUI 进程内直驱）；Nest 容器/DB/插件市场/工作流/Plan/Goal/
// subagent/search_context/session-store/conversation-memory（TUI v1 无这些域）。
// 只保留最小可用组成：
//   -       LLM：resolveLlm（config.json + WAW_LLM_* env）→ 真实模型；无 key 降级 StubLlm
//   -      工具：ToolRegistry + shell::exec（策略门）/ fs::read_file / fs::write_file /
//                misc::echo（stub 演示）/ misc::ask_human（HITL）
//   -   执行器：ToolExecutor(registry, log)
//   -   运行器：new AgentRunner(llm, executor)
// ToolRegistry 即 CLI 插件接口：外部代码拿到 composition 后可继续 register() 扩展工具。
import { ToolRegistry } from './tools/registry.js'
import { ToolExecutor } from './tools/executor.js'
import { SessionToolDisableStore } from './tools/session-tool-disables.js'
import { registerShellExecTool, readShellPolicyFromEnv } from './tools/shell.tool.js'
import type { ChildShellPolicyConfig } from './tools/shell.tool.js'
import { registerFsTools } from './tools/fs.tools.js'
import { registerEchoTool } from './tools/echo.tool.js'
import { registerHumanInputTool } from './tools/human-input.tool.js'
import { AgentRunner } from './runner.js'
import { StubLlm } from './stub-llm.js'
import { buildAgentsMdReminderForWorkspace } from './agents-md.js'
import { buildSystemPrompt } from './system-prompt.js'
import type { LlmProvider, ResolvedLlm, TuiLlmConfig } from './llm.js'
import { resolveLlm } from './llm.js'
import { layerLogger } from '../logging/index.js'

const log = layerLogger('composition', 'run', 'basic')

export interface AgentComposition {
  registry: ToolRegistry
  runner: AgentRunner
  /** 无 apiKey 时为 null（调用方据此显示 stub 警示） */
  llm: ResolvedLlm | null
  /** shell 策略配置（registry 内 shell::exec handler 已按它构造） */
  shellConfig: ChildShellPolicyConfig
  /** composition 冻结的全局工作区根（shell/fs 默认落根；RunParams.sandboxRoot 可覆盖） */
  workspaceRoot: string
  /** 构建单次 run 的 systemPrompt（AGENTS.md 每次现读） */
  buildSystemPrompt: () => string
  /** 会话级禁用名单：disable_tools/enable_tools 落此（每 run 重放到 RunToolSurface） */
  toolDisables: SessionToolDisableStore
}

export interface CreateCompositionOpts {
  /** 工作区根：默认进程 cwd */
  workspaceRoot?: string
  /** ~/.waw/tui/config.json 的 llm 段（可选） */
  llmConfig?: TuiLlmConfig
  env?: NodeJS.ProcessEnv
}

/**
 * 一次性静态组装。registry/runner 进程级幂等；buildSystemPrompt 每次 run 前调
 *（AGENTS.md / 工具注册表可能变化）。
 */
export function createComposition(opts: CreateCompositionOpts = {}): AgentComposition {
  const workspaceRoot = opts.workspaceRoot?.trim() || process.cwd()
  const env = opts.env ?? process.env

  const registry = new ToolRegistry()
  const shellConfig = readShellPolicyFromEnv(env)
  if (!shellConfig.workspaceRoot) shellConfig.workspaceRoot = workspaceRoot
  registerShellExecTool(registry, shellConfig)
  registerFsTools(registry, workspaceRoot)
  registerEchoTool(registry)
  registerHumanInputTool(registry)

  const llm = resolveLlm(opts.llmConfig, env)
  const provider: LlmProvider = llm?.provider ?? new StubLlm()
  const executor = new ToolExecutor(registry, layerLogger('tool-exec', 'tool', 'basic'))
  const runner = new AgentRunner(provider, executor)
  const toolDisables = new SessionToolDisableStore()

  log.info(
    {
      workspaceRoot,
      stub: !llm,
      model: llm?.model,
      tools: registry.list().length,
      event: 'composition.created',
    },
    'agent composition created',
  )

  return {
    registry,
    runner,
    llm,
    shellConfig,
    workspaceRoot,
    buildSystemPrompt: () =>
      buildSystemPrompt({
        registry,
        primaryRoot: workspaceRoot,
        writableRoots: [workspaceRoot],
        allowCustomCwd: shellConfig.policy === 'allowCustomCwd',
        agentsMdReminder: buildAgentsMdReminderForWorkspace(workspaceRoot) ?? undefined,
      }),
    toolDisables,
  }
}
