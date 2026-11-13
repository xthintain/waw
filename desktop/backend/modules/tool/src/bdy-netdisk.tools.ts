// 百度网盘简单命令族：对齐 baiduyunStorage `bdy cmd`（ls/mkdir/rm）+ filemanager copy/move。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { BdyCoreService } from '@desktop/bdy/bdy-core.service'
import type { ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('bdy-netdisk', 'tool', 'basic')

function textResult(data: unknown, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    ...(isError ? { isError: true } : {}),
  }
}

const SPACE = {
  type: 'string' as const,
  description:
    'cmd=应用沙箱 /apps/baiduyunStorage（默认，对齐 bdy cmd）；home=整盘（对齐 bdy home）',
  enum: ['cmd', 'home'],
}

export const bdyLsTool: ToolDefinition = {
  name: 'bdy::ls',
  description: '列出百度网盘目录。默认 cmd 空间（/apps/baiduyunStorage）；相对路径相对该根。',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '目录路径，缺省为空间根' },
      space: SPACE,
    },
  },
  usage: '列网盘目录。默认 /apps/baiduyunStorage；整盘用 space=home。',
  source: 'builtin',
}

export const bdySearchTool: ToolDefinition = {
  name: 'bdy::search',
  description: '按文件名关键字搜索百度网盘（远程 search，递归）。默认 cmd 空间。',
  inputSchema: {
    type: 'object',
    properties: {
      key: { type: 'string', description: '搜索关键字' },
      path: { type: 'string', description: '搜索起始目录，缺省为空间根' },
      space: SPACE,
    },
    required: ['key'],
  },
  usage: '网盘文件名搜索；key 必填，path 为起始目录。',
  source: 'builtin',
}

export const bdyMkdirTool: ToolDefinition = {
  name: 'bdy::mkdir',
  description: '在百度网盘创建目录（默认 -p 创建父目录）。对齐 bdy cmd mkdir。',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '要创建的远程目录' },
      parents: { type: 'boolean', description: '是否创建父目录，默认 true' },
      space: SPACE,
    },
    required: ['path'],
  },
  usage: '创建网盘目录；默认递归创建父目录。',
  source: 'builtin',
}

export const bdyRmTool: ToolDefinition = {
  name: 'bdy::rm',
  description: '删除百度网盘文件或目录。对齐 bdy cmd rm/delete（filemanager delete）。',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '单个路径' },
      paths: { type: 'array', items: { type: 'string' }, description: '多个路径' },
      space: SPACE,
    },
  },
  usage: '删除网盘路径；给 path 或 paths。不可恢复，路径必须明确。',
  source: 'builtin',
}

export const bdyCpTool: ToolDefinition = {
  name: 'bdy::cp',
  description: '复制百度网盘文件/目录（filemanager copy）。to 以 / 结尾视为目标目录。',
  inputSchema: {
    type: 'object',
    properties: {
      from: { type: 'string', description: '源路径' },
      to: { type: 'string', description: '目标路径或目录（目录请以 / 结尾）' },
      space: SPACE,
    },
    required: ['from', 'to'],
  },
  usage: '复制网盘对象；to 以 / 结尾则放到该目录并保留原名。',
  source: 'builtin',
}

export const bdyMvTool: ToolDefinition = {
  name: 'bdy::mv',
  description: '移动/重命名百度网盘文件/目录（filemanager move）。to 以 / 结尾视为目标目录。',
  inputSchema: {
    type: 'object',
    properties: {
      from: { type: 'string', description: '源路径' },
      to: { type: 'string', description: '目标路径或目录（目录请以 / 结尾）' },
      space: SPACE,
    },
    required: ['from', 'to'],
  },
  usage: '移动或重命名网盘对象；to 以 / 结尾则移入该目录。',
  source: 'builtin',
}

function asRpc(core: BdyCoreService | undefined) {
  return async (method: string, params: Record<string, unknown>, requestId?: string) => {
    if (!core) {
      return textResult({ error: 'bdy-core unavailable' }, true)
    }
    const t0 = Date.now()
    log.info({ requestId, event: `bdy.${method}.start`, method }, 'bdy netdisk start')
    try {
      const resp = await core.call(method, params, { requestId, timeoutMs: 60_000 })
      if (!resp.ok) {
        log.warn(
          { requestId, event: `bdy.${method}.fail`, method, ms: Date.now() - t0 },
          resp.error || method,
        )
        return textResult({ error: resp.error || `${method} failed` }, true)
      }
      log.info(
        { requestId, event: `bdy.${method}.done`, method, ms: Date.now() - t0 },
        'bdy netdisk done',
      )
      return textResult(resp.result ?? {})
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log.error(
        { requestId, event: `bdy.${method}.error`, method, ms: Date.now() - t0, err: msg },
        msg,
      )
      return textResult({ error: msg }, true)
    }
  }
}

export function registerBdyNetdiskTools(registry: ToolRegistry, core?: BdyCoreService): void {
  const rpc = asRpc(core)
  const wrap = (def: ToolDefinition, handler: ToolHandler) =>
    registry.register(
      { ...def, pluginId: BUILTIN_PLUGIN_ID, pluginName: BUILTIN_PLUGIN_NAME, source: 'builtin' },
      handler,
    )

  wrap(bdyLsTool, (args, ctx) =>
    rpc('netdisk.ls', { path: args.path, space: args.space }, ctx.requestId),
  )
  wrap(bdySearchTool, (args, ctx) =>
    rpc('netdisk.search', { key: args.key, path: args.path, space: args.space }, ctx.requestId),
  )
  wrap(bdyMkdirTool, (args, ctx) =>
    rpc(
      'netdisk.mkdir',
      { path: args.path, parents: args.parents, space: args.space },
      ctx.requestId,
    ),
  )
  wrap(bdyRmTool, (args, ctx) =>
    rpc('netdisk.rm', { path: args.path, paths: args.paths, space: args.space }, ctx.requestId),
  )
  wrap(bdyCpTool, (args, ctx) =>
    rpc('netdisk.cp', { from: args.from, to: args.to, space: args.space }, ctx.requestId),
  )
  wrap(bdyMvTool, (args, ctx) =>
    rpc('netdisk.mv', { from: args.from, to: args.to, space: args.space }, ctx.requestId),
  )
}
