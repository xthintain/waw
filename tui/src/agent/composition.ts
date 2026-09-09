// 复制自 agent-service@8cce5c34 cli/stdin-server.ts 装配模板（fork 大幅裁剪）。
// 剪除：stdio JSON-RPC 循环（TUI 进程内直驱）；Nest 容器/DB/插件市场/工作流/Plan/Goal/
// subagent/search_context/session-store/conversation-memory（TUI v1 无这些域）。
// 只保留最小可用组成：
//   -       LLM：resolveLlm（config.json + WAW_LLM_* env）→ 真实模型；无 key 降级 StubLlm
//   -      工具：ToolRegistry → 17 工具面（6 内置含 cmd::apply_patch + 11 元工具
//                tool::*/shell::*/plugin::*，注册顺序：builtin → hub/store/surface → 元工具 → bootstrap）
//   -   插件 Hub：PluginHubStore（plugins.json）+ PluginHubService（stdio 生命周期）——
//                bootstrap 只检查不拉起；tool::load / 实际调用才启用子进程
//   -   执行器：ToolExecutor(registry, log, hub)（usage/调用中护栏/ensure 自动拉起）
//   -   运行器：new AgentRunner(llm, executor)
// ToolRegistry 即 CLI 插件接口：外部代码拿到 composition 后可继续 register() 扩展工具；
// 对模型的扩展工具广告面 = RunToolSurface（compose 层兜底，run-controller 每 run 重建）。
import { ToolRegistry } from './tools/registry.js'
import { ToolExecutor } from './tools/executor.js'
import { SessionToolDisableStore } from './tools/session-tool-disables.js'
import { registerShellExecTool, readShellPolicyFromEnv } from './tools/shell.tool.js'
import type { ChildShellPolicyConfig } from './tools/shell.tool.js'
import { registerFsTools } from './tools/fs.tools.js'
import { registerEchoTool } from './tools/echo.tool.js'
import { registerHumanInputTool } from './tools/human-input.tool.js'
import { registerApplyPatchTool } from './tools/apply-patch.tool.js'
import { registerSearchToolsTool } from './tools/tool-search.tool.js'
import { registerLoadToolsTool } from './tools/tool-load.tool.js'
import { registerToolManagementTools } from './tools/tool-management.tools.js'
import { registerPluginLifecycleTools } from './tools/plugin-lifecycle.tools.js'
import { registerImportPluginsTool } from './tools/plugin-import.tool.js'
import { RunToolSurface } from './tools/tool-surface.js'
import { PluginHubService } from './plugin-hub/plugin-hub.js'
import { PluginHubStore } from './plugin-hub/plugin-hub-store.js'
import { AgentRunner } from './runner.js'
import { StubLlm } from './stub-llm.js'
import { buildAgentsMdReminderForWorkspace } from './agents-md.js'
import { buildSystemPrompt } from './system-prompt.js'
import type { LlmProvider, ResolvedLlm, TuiLlmConfig } from './llm.js'
import { resolveLlm } from './llm.js'
import type { McpServerConfig } from './mcp/mcp-client.js'
import { readPluginsConfig, type TuiPluginsConfig } from '../config/env.js'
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
  /** 插件 Hub（stdio 生命周期 + usage 统计 + env MCP）；bootstrap 已 fire-and-forget */
  pluginHub: PluginHubService
  /** compose 层工具广告面（元工具兜底；run-controller 每 run 以 registry+hub 重建） */
  toolSurface: RunToolSurface
}

export interface CreateCompositionOpts {
  /** 工作区根：默认进程 cwd */
  workspaceRoot?: string
  /** ~/.waw/tui/config.json 的 llm 段（可选） */
  llmConfig?: TuiLlmConfig
  env?: NodeJS.ProcessEnv
  /** 插件 hub 配置（测试注入；缺省从 env.TUI_CONFIG_DIR ?? ~/.waw/tui + config.json plugins 段 + MCP_SERVERS 推导） */
  plugins?: {
    storePath?: string
    installDir?: string
    envMcpServers?: McpServerConfig[]
  }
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
  // 内置工具面（6）：shell/fs/echo/ask_human + cmd::apply_patch（补丁）
  registerShellExecTool(registry, shellConfig)
  registerFsTools(registry, workspaceRoot)
  registerEchoTool(registry)
  registerHumanInputTool(registry)
  registerApplyPatchTool(registry, workspaceRoot)

  // 插件 Hub：本地文件 store + stdio 生命周期（bootstrap 只检查不拉起，fire-and-forget）
  const basePlugins = readPluginsConfig(env)
  const plugins: TuiPluginsConfig = {
    storePath: opts.plugins?.storePath ?? basePlugins.storePath,
    installDir: opts.plugins?.installDir ?? basePlugins.installDir,
    envMcpServers: opts.plugins?.envMcpServers ?? basePlugins.envMcpServers,
  }
  const store = new PluginHubStore(plugins.storePath)
  const hub = new PluginHubService(registry, store, {
    installDir: plugins.installDir,
    log: layerLogger('plugin-hub', 'plugin', 'basic'),
  })
  const surface = new RunToolSurface(registry, hub)

  const toolDisables = new SessionToolDisableStore()
  // 元工具（11）：tool::search/load + shell::register/disable/enable/list + plugin::list/…/import
  registerSearchToolsTool(registry)
  registerLoadToolsTool(registry, hub)
  registerToolManagementTools(registry, surface, workspaceRoot, toolDisables)
  registerPluginLifecycleTools(registry, hub)
  registerImportPluginsTool(registry, hub)

  // bootstrap 幂等且只做检查/加载 store；失败不阻断启动（无插件时为空 catalog）
  void hub.bootstrap(plugins.envMcpServers).catch((err) => {
    log.warn(
      { err: String(err), event: 'plugin_hub.bootstrap_failed' },
      'plugin hub bootstrap failed',
    )
  })

  const llm = resolveLlm(opts.llmConfig, env)
  const provider: LlmProvider = llm?.provider ?? new StubLlm()
  // 插件 Hub 注入执行器：recordToolUse / 调用中护栏（noteExternalCallStart）/
  // lookupAfterEnsure（实际调用才拉起）三者生效；内置工具 pluginId='hub:builtin' 全 no-op
  const executor = new ToolExecutor(registry, layerLogger('tool-exec', 'tool', 'basic'), hub)
  const runner = new AgentRunner(provider, executor)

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
    pluginHub: hub,
    toolSurface: surface,
  }
}
