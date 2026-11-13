// shell::set_proxy：设置/清除工作区级 shell 代理。设置后所有 shell::exec / shell::register 命令自动注入代理环境变量；传空 url 清除。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { WorkspaceSettingsService } from '@desktop/settings/workspace-settings.service'
import type { ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('shell-proxy', 'tool', 'basic')

export const setShellProxyTool: ToolDefinition = {
  name: 'shell::set_proxy',
  description:
    '设置/清除工作区级 shell 代理。传 url 后所有 shell::exec / shell::register 命令自动注入 HTTP_PROXY/HTTPS_PROXY/ALL_PROXY/NO_PROXY 环境变量走代理；传空 url 或省略 url 即清除代理。',
  inputSchema: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description:
          '代理地址，如 http://127.0.0.1:7890 / socks5://127.0.0.1:1080。传空字符串即关闭代理。',
      },
      noProxy: {
        type: 'string',
        description: '可选：不走代理的主机，逗号分隔，如 localhost,127.0.0.1',
      },
    },
    required: [],
  },
  usage: '设置 shell 代理：传 url 生效于后续 shell 命令；传空 url 清除；noProxy 可选。',
  source: 'builtin',
  category: 'shell',
}

export function registerSetShellProxyTool(
  registry: ToolRegistry,
  settings: WorkspaceSettingsService,
): void {
  const handler: ToolHandler = async (args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    // 注意：空字符串表示「清除」，须原样传 ''（而非 undefined），让 update 覆盖旧值
    const url = typeof args.url === 'string' ? args.url.trim() : undefined
    const noProxy = typeof args.noProxy === 'string' ? args.noProxy.trim() : undefined
    log.info(
      { requestId, event: 'set_shell_proxy.start', hasUrl: url !== undefined },
      'shell::set_proxy start',
    )
    const t0 = Date.now()

    const next = await settings.update({
      shellProxy: { url, noProxy },
    })

    const result = {
      ok: true,
      proxy: next.shellProxy,
      message: url ? `shell proxy set to ${url}` : 'shell proxy cleared',
    }
    log.info(
      { requestId, event: 'set_shell_proxy.done', ms: Date.now() - t0, hasUrl: url !== undefined },
      'shell::set_proxy done',
    )
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
  }

  registry.register(
    {
      ...setShellProxyTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    handler,
  )
}
