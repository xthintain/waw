// cmd::apply_patch：将 unified diff 安全应用到当前工作区。
// 归属 cmd 族：它是结构化代码变更命令，不是任意 shell，也不是单文件 fs 写入。
import { spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import type { ToolContext, ToolHandler, ToolRegistry } from './tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids'
import type { WorkspaceSettingsService } from '../settings/workspace-settings.service'
import { layerLogger } from '../../shared/logger'

const log = layerLogger('apply-patch', 'tool', 'basic')
const MAX_PATCH_BYTES = 2 * 1024 * 1024

export const applyPatchTool: ToolDefinition = {
  name: 'cmd::apply_patch',
  description:
    '将 unified diff 应用到当前工作区。patch 通过 stdin 传入，不执行任意 shell；路径仍受当前工作区可写根约束。',
  inputSchema: {
    type: 'object',
    properties: {
      patch: {
        type: 'string',
        description: '标准 unified diff 文本。不要包裹 markdown 代码围栏。',
      },
    },
    required: ['patch'],
  },
  usage: '应用代码补丁。patch 必须是标准 unified diff；先读取目标文件并确认上下文，再调用本工具。',
  source: 'builtin',
  category: 'cmd',
}

function result(text: string, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  }
}

function workspaceRoot(ctx: ToolContext, settings: WorkspaceSettingsService): string {
  if (ctx.sandboxRoot) return ctx.sandboxRoot
  if (ctx.remoteWorkspaceRoot) return ctx.remoteWorkspaceRoot
  if (ctx.writableRoots?.[0]) return ctx.writableRoots[0]
  return settings.peekWorkspaceRoot()
}

async function runApplyPatch(
  root: string,
  patch: string,
  signal: AbortSignal,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const script = join(root, 'bin', 'apply_patch')
  await access(script, constants.X_OK)
  return await new Promise((resolve, reject) => {
    const child = spawn(script, [], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'], signal })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk))
    child.on('error', reject)
    child.on('close', (code) =>
      resolve({
        code,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      }),
    )
    child.stdin.end(patch)
  })
}

export function createApplyPatchHandler(settings: WorkspaceSettingsService): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
    const patch = String(args.patch ?? '')
    if (!patch.trim()) return result('patch is required', true)
    if (Buffer.byteLength(patch, 'utf8') > MAX_PATCH_BYTES) {
      return result(`patch exceeds ${MAX_PATCH_BYTES} bytes`, true)
    }
    if (ctx.remoteTargetId) {
      return result(
        'cmd::apply_patch requires a local workspace; use shell::exec on a remote target',
        true,
      )
    }

    const root = workspaceRoot(ctx, settings)
    log.info(
      {
        requestId: ctx.requestId,
        root,
        bytes: Buffer.byteLength(patch),
        event: 'apply_patch.start',
      },
      'apply_patch start',
    )
    try {
      const applied = await runApplyPatch(root, patch, ctx.signal)
      const output = [applied.stdout.trim(), applied.stderr.trim()].filter(Boolean).join('\n')
      if (applied.code !== 0) {
        log.warn(
          { requestId: ctx.requestId, root, code: applied.code, event: 'apply_patch.failed' },
          'apply_patch rejected',
        )
        return result(output || `apply_patch failed with exit code ${applied.code}`, true)
      }
      log.info({ requestId: ctx.requestId, root, event: 'apply_patch.done' }, 'apply_patch done')
      return result(output || 'patch applied successfully')
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.error(
        { requestId: ctx.requestId, root, err: message, event: 'apply_patch.failed' },
        'apply_patch failed',
      )
      return result(`apply_patch failed: ${message}`, true)
    }
  }
}

export function registerApplyPatchTool(
  registry: ToolRegistry,
  settings: WorkspaceSettingsService,
): void {
  registry.register(
    {
      ...applyPatchTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    createApplyPatchHandler(settings),
  )
}
