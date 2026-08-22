// 工作区文件工具：本机 fs 与远端 read_file/write_file/stat；本机支持多 writableRoots。
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import type { WorkspaceSettingsService } from '../settings/workspace-settings.service'
import type { SshRemoteService } from '../remote/ssh-remote.service'
import type { ToolHandler, ToolRegistry } from './tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids'
import { resolvePathAgainstRoots } from '../workspaces/resolve-execution-roots'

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
    const pathRaw = String(args.path ?? '')
    if (ctx.remoteTargetId && remote) {
      try {
        const content = await remote.readFile(ctx.remoteTargetId, pathRaw)
        return textResult({ path: pathRaw, content, remoteTargetId: ctx.remoteTargetId })
      } catch (err) {
        return textResult(
          { error: err instanceof Error ? err.message : String(err), path: pathRaw },
          true,
        )
      }
    }
    const { primary, roots } = localRoots(ctx, settings)
    const resolved = resolvePathAgainstRoots(roots, primary, pathRaw)
    if (!resolved.ok) return textResult({ error: resolved.error }, true)
    try {
      const content = readFileSync(resolved.path, 'utf8')
      return textResult({ path: resolved.path, content })
    } catch (err) {
      return textResult(
        { error: err instanceof Error ? err.message : String(err), path: resolved.path },
        true,
      )
    }
  })

  wrap(writeFileTool, async (args, ctx) => {
    const pathRaw = String(args.path ?? '')
    const content = String(args.content ?? '')
    const mkdir = args.mkdir !== false
    if (ctx.remoteTargetId && remote) {
      try {
        await remote.writeFile(ctx.remoteTargetId, pathRaw, content, mkdir)
        return textResult({
          path: pathRaw,
          bytes: Buffer.byteLength(content, 'utf8'),
          remoteTargetId: ctx.remoteTargetId,
        })
      } catch (err) {
        return textResult(
          { error: err instanceof Error ? err.message : String(err), path: pathRaw },
          true,
        )
      }
    }
    const { primary, roots } = localRoots(ctx, settings)
    const resolved = resolvePathAgainstRoots(roots, primary, pathRaw)
    if (!resolved.ok) return textResult({ error: resolved.error }, true)
    try {
      if (mkdir) mkdirSync(dirname(resolved.path), { recursive: true })
      writeFileSync(resolved.path, content, 'utf8')
      return textResult({ path: resolved.path, bytes: Buffer.byteLength(content, 'utf8') })
    } catch (err) {
      return textResult(
        { error: err instanceof Error ? err.message : String(err), path: resolved.path },
        true,
      )
    }
  })

  wrap(statPathTool, async (args, ctx) => {
    const pathRaw = String(args.path ?? '')
    if (ctx.remoteTargetId && remote) {
      try {
        const st = await remote.stat(ctx.remoteTargetId, pathRaw)
        return textResult({ ...st, remoteTargetId: ctx.remoteTargetId })
      } catch (err) {
        return textResult(
          { error: err instanceof Error ? err.message : String(err), path: pathRaw },
          true,
        )
      }
    }
    const { primary, roots } = localRoots(ctx, settings)
    const resolved = resolvePathAgainstRoots(roots, primary, pathRaw)
    if (!resolved.ok) return textResult({ error: resolved.error }, true)
    try {
      const st = statSync(resolved.path)
      return textResult({
        path: resolved.path,
        size: st.size,
        isDir: st.isDirectory(),
        mode: st.mode.toString(8),
        modTime: st.mtime.toISOString(),
      })
    } catch (err) {
      return textResult(
        { error: err instanceof Error ? err.message : String(err), path: resolved.path },
        true,
      )
    }
  })
}
