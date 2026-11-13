// 工具模块聚合：注册内置工具 + 重导出 harness 核心类型。
// 注意：BUILTIN_PLUGIN_ID 在 builtin-ids.ts，plugin-hub 只依赖叶子文件，避免与 index 成环。
import { layerLogger } from '@desktop/shared/logger'
import type { ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { calculatorHandler, calculatorTool } from './calculator.tool'
import { browserUseHandler, browserUseTool } from './browser-use.tool'
import { datetimeHandler, datetimeTool } from './datetime.tool'
import { echoHandler, echoTool } from './echo.tool'
import { humanInputHandler, humanInputTool } from './human-input.tool'
import { presentHandler, presentTool } from './present.tool'
import { layoutSpecHandler, layoutSpecTool } from './layout-spec.tool'
import { httpFetchHandler, httpFetchTool } from './http-fetch.tool'
import { webSearchHandler, webSearchTool } from './web-search.tool'
import { shellExecHandler, shellExecTool, registerShellExecTool } from './shell-exec.tool'
import { registerSwitchWorkspaceTool } from './switch-workspace.tool'
import { registerToolManagementTools } from './tool-management.tools'
import { registerWorkspaceFsTools } from './workspace-fs.tools'
import { registerReadImageTool } from './read-image.tool'
import { registerListModelsTool } from './list-models.tool'
import { registerBdyNetdiskTools } from './bdy-netdisk.tools'
import { registerE2bSandboxTool } from './e2b-sandbox.tool'
import { registerEnvdManageTool } from './envd-manage.tool'
import type { PluginHubService } from '@desktop/plugin/hub/plugin-hub.service'
import type { WorkspaceSettingsService } from '@desktop/settings/workspace-settings.service'
import type { SshRemoteService } from '@desktop/remote/ssh-remote.service'
import type { WorkspaceProjectsStore } from '@desktop/workspace/workspace-projects.store'
import type { SessionStore } from '@desktop/session/session-store'
import type { LlmHubService } from '@desktop/llm-hub/llm-hub.service'
import type { SessionToolDisableStore } from '@desktop/session/tools/session-tool-disables'
import type { BdyCoreService } from '@desktop/bdy/bdy-core.service'
import { registerInstallPluginTool } from './install-plugin.tool'
import { registerImportPluginsTool } from './import-plugins.tool'
import { registerPluginLifecycleTools } from './plugin-lifecycle.tools'
import { registerSearchPluginsTool } from './search-plugins.tool'
import { registerSearchToolsTool } from './search-tools.tool'
import { registerLoadToolsTool } from './load-tools.tool'
import { registerSetSessionTitleTool } from '@desktop/session/tools/set-session-title.tool'
import { registerSetShellProxyTool } from './shell-proxy.tool'
import { registerMemoryTools } from './memory.tools'
import { KnowledgeGraphStore } from '@desktop/session/knowledge-graph.store'
import { registerApplyPatchTool } from './apply-patch.tool'
import { registerCodemapTool } from './codemap.tool'
import { registerSyntaxCheckTool } from './syntax-check.tool'
import { skillReadHandler, skillReadTool } from './skill-book.tool'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'

const log = layerLogger('tools', 'tool', 'basic')

export { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
export { HOOK_LINE_COUNT_GUARD_ID, HOOK_SYNTAX_GUARD_ID } from '@desktop/hooks/code-guard-hooks'
export { RunToolSurface, DEFAULT_TOOL_CATALOG_LIMIT, isBuiltinToolDef } from './run-tool-surface'
export type { ToolBrief, ToolUsageLookup } from './run-tool-surface'

/** 把内置工具注册到 registry。幂等由调用方保证（每个进程一次）。 */
export function registerBuiltinTools(
  registry: ToolRegistry,
  settings?: WorkspaceSettingsService,
  remote?: SshRemoteService,
  opts?: {
    projects?: WorkspaceProjectsStore
    sessions?: SessionStore
    llmHub?: LlmHubService
    disableStore?: SessionToolDisableStore
    bdy?: BdyCoreService
  },
): void {
  const wrap = (def: typeof echoTool, handler: typeof echoHandler) =>
    registry.register(
      {
        ...def,
        pluginId: BUILTIN_PLUGIN_ID,
        pluginName: BUILTIN_PLUGIN_NAME,
        source: def.source ?? 'builtin',
      },
      handler,
    )
  wrap(echoTool, echoHandler)
  wrap(calculatorTool, calculatorHandler)
  wrap(datetimeTool, datetimeHandler)
  wrap(httpFetchTool, httpFetchHandler)
  wrap(webSearchTool, webSearchHandler)
  registerCodemapTool(registry, settings)
  registerSyntaxCheckTool(registry, settings)
  // 知识图谱记忆内置工具（本地读写 memory.jsonl，无子进程/无插件依赖）
  registerMemoryTools(registry, new KnowledgeGraphStore())
  if (settings) {
    registerShellExecTool(registry, settings, remote)
    registerSetShellProxyTool(registry, settings)
    registerWorkspaceFsTools(registry, settings, remote)
    registerApplyPatchTool(registry, settings)
    registerReadImageTool(registry, settings, { llmHub: opts?.llmHub })
    registerSwitchWorkspaceTool(registry, {
      settings,
      projects: opts?.projects,
      sessions: opts?.sessions,
    })
    registerToolManagementTools(registry, settings, remote, opts?.disableStore)
    registerE2bSandboxTool(registry, settings)
    registerEnvdManageTool(registry)
  } else {
    wrap(shellExecTool, shellExecHandler)
  }
  wrap(browserUseTool, browserUseHandler)
  wrap(humanInputTool, humanInputHandler)
  wrap(skillReadTool, skillReadHandler)
  wrap(presentTool, presentHandler)
  wrap(layoutSpecTool, layoutSpecHandler)
  registerBdyNetdiskTools(registry, opts?.bdy)
  if (opts?.llmHub) {
    registerListModelsTool(registry, opts.llmHub)
  }
  if (opts?.sessions) {
    registerSetSessionTitleTool(registry, opts.sessions)
  }
  log.debug({ event: 'builtin_tools.registered' }, 'builtin tools registered')
}

/** 依赖 PluginHub 的内置 agent 工具（搜索工具/加载工具/搜插件/安装/列表/配置/重载/卸载）。 */
export function registerAgentTools(registry: ToolRegistry, hub: PluginHubService): void {
  registerInstallPluginTool(registry, hub)
  registerImportPluginsTool(registry, hub)
  registerPluginLifecycleTools(registry, hub)
  registerSearchPluginsTool(registry, hub)
  registerSearchToolsTool(registry)
  registerLoadToolsTool(registry, hub)
  log.debug({ event: 'agent_tools.registered' }, 'agent plugin tools registered')
}

export * from '@desktop/shared/tools/tool-registry'
export * from './tool-executor'
