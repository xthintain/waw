// 工作区文件工具：本机 fs 与远端 read_file/write_file/stat；本机支持多 writableRoots。
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { WorkspaceSettingsService } from '@desktop/settings/workspace-settings.service'
import type { SshRemoteService } from '@desktop/remote/ssh-remote.service'
import type { ToolHandler, ToolRegistry } from './tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids'
import { resolvePathAgainstRoots } from '@desktop/workspace/resolve-execution-roots'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('workspace-fs', 'tool', 'basic')

function textResult(data: unknown, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    ...(isError ? { isError: true } : {}),
  }
}

function localRoots(
  ctx: {
    remoteWorkspaceRoot?: string
    sandboxRoot?: string
    writableRoots?: string[]
  },
  settings: WorkspaceSettingsService,
): { primary: string; roots: string[] } {
  if (ctx.remoteWorkspaceRoot) {
    return { primary: ctx.remoteWorkspaceRoot, roots: [ctx.remoteWorkspaceRoot] }
  }
  const primary = ctx.sandboxRoot ?? settings.peekWorkspaceRoot()
  const roots = ctx.writableRoots && ctx.writableRoots.length > 0 ? ctx.writableRoots : [primary]
  return { primary, roots }
}

export const readFileTool: ToolDefinition = {
  name: 'fs::read_file',
  description:
    '读取工作区内文件全文。会话绑定远程目标时走远端 RPC，否则本机（可多 root）。相对路径相对 primary 根。',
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
  description:
    '写入工作区内文件（默认创建父目录）。会话绑定远程目标时走远端 RPC，否则本机（可多 root）。',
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

export const statPathTool: ToolDefinition = {
  name: 'fs::stat_path',
  description:
    '对工作区内路径做 stat（size/isDir/mode/modTime）。远程会话走远端 RPC，否则本机（可多 root）。',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string' },
    },
    required: ['path'],
  },
  usage: '对路径做 stat（size/isDir/mode/modTime）。',
  source: 'builtin',
}

export function registerWorkspaceFsTools(
  registry: ToolRegistry,
  settings: WorkspaceSettingsService,
  remote?: SshRemoteService,
): void {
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
    log.info(
      {
        requestId,
        event: 'fs.read_file.start',
        path: pathRaw,
        remote: Boolean(ctx.remoteTargetId),
      },
      'fs::read_file start',
    )
    const t0 = Date.now()
    if (ctx.remoteTargetId && remote) {
      try {
        const content = await remote.readFile(ctx.remoteTargetId, pathRaw)
        log.info(
          {
            requestId,
            event: 'fs.read_file.done',
            ms: Date.now() - t0,
            path: pathRaw,
            remote: true,
            bytes: Buffer.byteLength(content, 'utf8'),
          },
          'fs::read_file done',
        )
        return textResult({ path: pathRaw, content, remoteTargetId: ctx.remoteTargetId })
      } catch (err) {
        log.error(
          {
            requestId,
            event: 'fs.read_file.failed',
            ms: Date.now() - t0,
            path: pathRaw,
            remote: true,
            err: err instanceof Error ? err.message : String(err),
          },
          'fs::read_file failed',
        )
        return textResult(
          { error: err instanceof Error ? err.message : String(err), path: pathRaw },
          true,
        )
      }
    }
    const { primary, roots } = localRoots(ctx, settings)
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
        remote: Boolean(ctx.remoteTargetId),
        bytes: Buffer.byteLength(content, 'utf8'),
      },
      'fs::write_file start',
    )
    const t0 = Date.now()
    if (ctx.remoteTargetId && remote) {
      try {
        await remote.writeFile(ctx.remoteTargetId, pathRaw, content, mkdir)
        log.info(
          {
            requestId,
            event: 'fs.write_file.done',
            ms: Date.now() - t0,
            path: pathRaw,
            remote: true,
          },
          'fs::write_file done',
        )
        return textResult({
          path: pathRaw,
          bytes: Buffer.byteLength(content, 'utf8'),
          remoteTargetId: ctx.remoteTargetId,
        })
      } catch (err) {
        log.error(
          {
            requestId,
            event: 'fs.write_file.failed',
            ms: Date.now() - t0,
            path: pathRaw,
            remote: true,
            err: err instanceof Error ? err.message : String(err),
          },
          'fs::write_file failed',
        )
        return textResult(
          { error: err instanceof Error ? err.message : String(err), path: pathRaw },
          true,
        )
      }
    }
    const { primary, roots } = localRoots(ctx, settings)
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

  wrap(statPathTool, async (args, ctx) => {
    const requestId = ctx.requestId
    const pathRaw = String(args.path ?? '')
    log.info(
      {
        requestId,
        event: 'fs.stat_path.start',
        path: pathRaw,
        remote: Boolean(ctx.remoteTargetId),
      },
      'fs::stat_path start',
    )
    const t0 = Date.now()
    if (ctx.remoteTargetId && remote) {
      try {
        const st = await remote.stat(ctx.remoteTargetId, pathRaw)
        log.info(
          {
            requestId,
            event: 'fs.stat_path.done',
            ms: Date.now() - t0,
            path: pathRaw,
            remote: true,
          },
          'fs::stat_path done',
        )
        return textResult({ ...st, remoteTargetId: ctx.remoteTargetId })
      } catch (err) {
        log.error(
          {
            requestId,
            event: 'fs.stat_path.failed',
            ms: Date.now() - t0,
            path: pathRaw,
            remote: true,
            err: err instanceof Error ? err.message : String(err),
          },
          'fs::stat_path failed',
        )
        return textResult(
          { error: err instanceof Error ? err.message : String(err), path: pathRaw },
          true,
        )
      }
    }
    const { primary, roots } = localRoots(ctx, settings)
    const resolved = resolvePathAgainstRoots(roots, primary, pathRaw)
    if (!resolved.ok) {
      log.warn(
        {
          requestId,
          event: 'fs.stat_path.failed',
          ms: Date.now() - t0,
          path: pathRaw,
          reason: resolved.error,
        },
        'fs::stat_path path not in roots',
      )
      return textResult({ error: resolved.error }, true)
    }
    try {
      const st = statSync(resolved.path)
      log.info(
        { requestId, event: 'fs.stat_path.done', ms: Date.now() - t0, path: resolved.path },
        'fs::stat_path done',
      )
      return textResult({
        path: resolved.path,
        size: st.size,
        isDir: st.isDirectory(),
        mode: st.mode.toString(8),
        modTime: st.mtime.toISOString(),
      })
    } catch (err) {
      log.error(
        {
          requestId,
          event: 'fs.stat_path.failed',
          ms: Date.now() - t0,
          path: resolved.path,
          err: err instanceof Error ? err.message : String(err),
        },
        'fs::stat_path failed',
      )
      return textResult(
        { error: err instanceof Error ? err.message : String(err), path: resolved.path },
        true,
      )
    }
  })
}
