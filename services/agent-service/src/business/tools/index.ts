// 工具模块聚合：注册内置工具 + 重导出 harness 核心类型。
// 注意：BUILTIN_PLUGIN_ID 在 builtin-ids.ts，plugin-hub 只依赖叶子文件，避免与 index 成环。
import { layerLogger } from '../../shared/logger'
import type { ToolRegistry } from './surface/tool-registry'
import { calculatorHandler, calculatorTool } from './builtin/calculator.tool'
import { browserUseHandler, browserUseTool } from './host/browser-use.tool'
import { datetimeHandler, datetimeTool } from './builtin/datetime.tool'
import { echoHandler, echoTool } from './builtin/echo.tool'
import { humanInputHandler, humanInputTool } from './builtin/human-input.tool'
import { presentHandler, presentTool } from './builtin/present.tool'
import { layoutSpecHandler, layoutSpecTool } from './builtin/layout-spec.tool'
import { httpFetchHandler, httpFetchTool } from './builtin/http-fetch.tool'
import { webSearchHandler, webSearchTool } from './builtin/web-search.tool'
import { shellExecHandler, shellExecTool, registerShellExecTool } from './host/shell-exec.tool'
import { registerSwitchWorkspaceTool } from './host/switch-workspace.tool'
import { registerToolManagementTools } from './surface/tool-management.tools'
import { registerWorkspaceFsTools } from './host/workspace-fs.tools'
import { registerReadImageTool } from './builtin/read-image.tool'
import { registerListModelsTool } from './surface/list-models.tool'
import { registerBdyNetdiskTools } from './builtin/bdy-netdisk.tools'
import { registerE2bSandboxTool } from './host/e2b-sandbox.tool'
import { registerEnvdManageTool } from './host/envd-manage.tool'
import type { PluginHubService } from '../plugin-hub/plugin-hub.service'
import type { WorkspaceSettingsService } from '../settings/workspace-settings.service'
import type { SshRemoteService } from '../remote/ssh-remote.service'
import type { WorkspaceProjectsStore } from '../workspaces/workspace-projects.store'
import type { SessionStore } from '../session-store'
import type { LlmHubService } from '../llm-hub/llm-hub.service'
import type { SessionToolDisableStore } from './surface/session-tool-disables'
import type { BdyCoreService } from '../bdy/bdy-core.service'
import { registerInstallPluginTool } from './surface/install-plugin.tool'
import { registerImportPluginsTool } from './surface/import-plugins.tool'
import { registerPluginLifecycleTools } from './surface/plugin-lifecycle.tools'
import { registerSearchPluginsTool } from './surface/search-plugins.tool'
import { registerSearchToolsTool } from './surface/search-tools.tool'
import { registerLoadToolsTool } from './surface/load-tools.tool'
import { registerSetSessionTitleTool } from './builtin/set-session-title.tool'
import { registerSetShellProxyTool } from './host/shell-proxy.tool'
import { registerMemoryTools } from './builtin/memory.tools'
import { KnowledgeGraphStore } from '../knowledge-graph.store'
import { registerApplyPatchTool } from './host/apply-patch.tool'
import { registerCodemapTool } from './host/codemap.tool'
import { registerSyntaxCheckTool } from './host/syntax-check.tool'
import { skillReadHandler, skillReadTool } from './builtin/skill-book.tool'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './surface/builtin-ids'

const log = layerLogger('tools', 'tool', 'basic')

export { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './surface/builtin-ids'
export { HOOK_LINE_COUNT_GUARD_ID, HOOK_SYNTAX_GUARD_ID } from '../hooks/code-guard-hooks'
export {
  RunToolSurface,
  DEFAULT_TOOL_CATALOG_LIMIT,
  isBuiltinToolDef,
} from './surface/run-tool-surface'
export type { ToolBrief, ToolUsageLookup } from './surface/run-tool-surface'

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

export * from './surface/tool-registry'
export * from './surface/tool-executor'
