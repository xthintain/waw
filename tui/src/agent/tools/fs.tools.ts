// 复制自 agent-service@8cce5c34 business/tools/workspace-fs.tools.ts（fork）。
// 剪除：远端 RPC 分支（SshRemoteService）、fs::stat_path、WorkspaceSettingsService
// 依赖（primary 根由 composition 注入 getter）。
// 工作区文件工具：本机 fs read_file/write_file；路径经 resolvePathAgainstRoots 围栏。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import type { ToolHandler, ToolRegistry } from './registry.js'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids.js'
import { resolvePathAgainstRoots } from './paths.js'
import { layerLogger } from '../../logging/index.js'

const log = layerLogger('workspace-fs', 'tool', 'basic')

function textResult(data: unknown, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    ...(isError ? { isError: true } : {}),
  }
}

/** primary 根：本轮 sandboxRoot 优先，否则 composition 冻结的全局根。 */
function localRoots(
  ctx: { sandboxRoot?: string; writableRoots?: string[] },
  globalRoot: string,
): { primary: string; roots: string[] } {
  const primary = ctx.sandboxRoot ?? globalRoot
  const roots = ctx.writableRoots && ctx.writableRoots.length > 0 ? ctx.writableRoots : [primary]
  return { primary, roots }
}

export const readFileTool: ToolDefinition = {
  name: 'fs::read_file',
  description: '读取工作区内文件全文（本机）。相对路径相对 primary 根；路径须在可写根内。',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '文件路径（相对或绝对，须在可写根内）' },
    },
    required: ['path'],
  },
  usage: '读取文件全文；相对路径相对 primary 根。',
  source: 'builtin',
}

export const writeFileTool: ToolDefinition = {
  name: 'fs::write_file',
  description: '写入工作区内文件（本机，默认创建父目录）。相对路径相对 primary 根。',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      content: { type: 'string' },
      mkdir: { type: 'boolean', description: '是否创建父目录，默认 true' },
    },
    required: ['path', 'content'],
  },
  usage: '写入文件（默认创建父目录）。内容给原始文本（真实换行/引号），勿自写转义序列。',
  source: 'builtin',
}

export function registerFsTools(registry: ToolRegistry, globalRoot: string): void {
  const wrap = (def: ToolDefinition, handler: ToolHandler) =>
    registry.register(
      {
        ...def,
        pluginId: BUILTIN_PLUGIN_ID,
        pluginName: BUILTIN_PLUGIN_NAME,
        source: 'builtin',
      },
      handler,
    )

  wrap(readFileTool, async (args, ctx) => {
    const requestId = ctx.requestId
    const pathRaw = String(args.path ?? '')
    log.info({ requestId, event: 'fs.read_file.start', path: pathRaw }, 'fs::read_file start')
    const t0 = Date.now()
    const { primary, roots } = localRoots(ctx, globalRoot)
    const resolved = resolvePathAgainstRoots(roots, primary, pathRaw)
    if (!resolved.ok) {
      log.warn(
        {
          requestId,
          event: 'fs.read_file.failed',
          ms: Date.now() - t0,
          path: pathRaw,
          reason: resolved.error,
        },
        'fs::read_file path not in roots',
      )
      return textResult({ error: resolved.error }, true)
    }
    try {
      const content = readFileSync(resolved.path, 'utf8')
      log.info(
        {
          requestId,
          event: 'fs.read_file.done',
          ms: Date.now() - t0,
          path: resolved.path,
          bytes: Buffer.byteLength(content, 'utf8'),
        },
        'fs::read_file done',
      )
      return textResult({ path: resolved.path, content })
    } catch (err) {
      log.error(
        {
          requestId,
          event: 'fs.read_file.failed',
          ms: Date.now() - t0,
          path: resolved.path,
          err: err instanceof Error ? err.message : String(err),
        },
        'fs::read_file failed',
      )
      return textResult(
        { error: err instanceof Error ? err.message : String(err), path: resolved.path },
        true,
      )
    }
  })

  wrap(writeFileTool, async (args, ctx) => {
    const requestId = ctx.requestId
    const pathRaw = String(args.path ?? '')
    const content = String(args.content ?? '')
    const mkdir = args.mkdir !== false
    log.info(
      {
        requestId,
        event: 'fs.write_file.start',
        path: pathRaw,
        bytes: Buffer.byteLength(content, 'utf8'),
      },
      'fs::write_file start',
    )
    const t0 = Date.now()
    const { primary, roots } = localRoots(ctx, globalRoot)
    const resolved = resolvePathAgainstRoots(roots, primary, pathRaw)
    if (!resolved.ok) {
      log.warn(
        {
          requestId,
          event: 'fs.write_file.failed',
          ms: Date.now() - t0,
          path: pathRaw,
          reason: resolved.error,
        },
        'fs::write_file path not in roots',
      )
      return textResult({ error: resolved.error }, true)
    }
    try {
      if (mkdir) mkdirSync(dirname(resolved.path), { recursive: true })
      writeFileSync(resolved.path, content, 'utf8')
      log.info(
        { requestId, event: 'fs.write_file.done', ms: Date.now() - t0, path: resolved.path },
        'fs::write_file done',
      )
      return textResult({ path: resolved.path, bytes: Buffer.byteLength(content, 'utf8') })
    } catch (err) {
      log.error(
        {
          requestId,
          event: 'fs.write_file.failed',
          ms: Date.now() - t0,
          path: resolved.path,
          err: err instanceof Error ? err.message : String(err),
        },
        'fs::write_file failed',
      )
      return textResult(
        { error: err instanceof Error ? err.message : String(err), path: resolved.path },
        true,
      )
    }
  })
}
