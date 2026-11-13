// cmd::apply_patch：unified diff 走 git apply；Codex *** Begin Patch 走本地应用。
// 归属 cmd 族：结构化代码变更，不是任意 shell。不依赖 gitignore 的 bin/apply_patch。
import { spawn } from 'node:child_process'
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { ToolContext, ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import type { WorkspaceSettingsService } from '@desktop/settings/workspace-settings.service'
import { layerLogger } from '@desktop/shared/logger'
import { applyCodexPatch, looksLikeCodexPatch, sanitizeApplyPatchArgs } from './apply-patch-text'

const log = layerLogger('apply-patch', 'tool', 'basic')
const MAX_PATCH_BYTES = 2 * 1024 * 1024

export const applyPatchTool: ToolDefinition = {
  name: 'cmd::apply_patch',
  description:
    '将补丁应用到当前工作区。唯一参数是 patch（unified diff 或 *** Begin Patch）。没有 git 开关、没有 --allow-empty。',
  inputSchema: {
    type: 'object',
    properties: {
      patch: {
        type: 'string',
        description:
          '补丁正文。JSON 字符串里用真正的换行，不要写成两个字符反斜杠+n。不要 markdown 围栏，不要附加 --allow-empty。',
      },
    },
    required: ['patch'],
  },
  usage:
    '唯一参数 patch。写标准 unified diff（---/+++ /@@）或 Codex（*** Begin Patch / *** Update File:）。JSON 协议会编码换行，不要在补丁里手打 \\n 两个字符。没有 --allow-empty 或其他 git 参数；空补丁会失败。先读目标文件再打补丁。',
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

async function runGitApply(
  root: string,
  patch: string,
  signal: AbortSignal,
  extra: string[] = [],
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return await new Promise((resolve, reject) => {
    const child = spawn('git', ['apply', '--whitespace=nowarn', ...extra, '-'], {
      cwd: root,
      stdio: ['pipe', 'pipe', 'pipe'],
      signal,
      windowsHide: true,
    })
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

function hintOnInvalidPatch(gitOutput: string): string {
  return [
    gitOutput,
    'cmd::apply_patch 只有 patch 一个参数：标准 unified diff，或 Codex *** Begin Patch。',
    'JSON 参数里换行必须是真正的换行，不要写成两个字符 \\n。没有 --allow-empty。',
  ]
    .filter(Boolean)
    .join('\n')
}

export function createApplyPatchHandler(settings: WorkspaceSettingsService): ToolHandler {
  return async (rawArgs, ctx): Promise<CallToolResult> => {
    const args = sanitizeApplyPatchArgs(rawArgs) as Record<string, unknown>
    let patch = String(args.patch ?? '')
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
    if (!patch.endsWith('\n')) patch += '\n'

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
      if (looksLikeCodexPatch(patch)) {
        const done = applyCodexPatch(root, patch)
        log.info({ requestId: ctx.requestId, root, event: 'apply_patch.done' }, 'apply_patch done')
        return result(done.join('\n') || 'patch applied successfully')
      }

      let applied = await runGitApply(root, patch, ctx.signal)
      if (applied.code !== 0) {
        applied = await runGitApply(root, patch, ctx.signal, ['-p0'])
      }
      const output = [applied.stdout.trim(), applied.stderr.trim()].filter(Boolean).join('\n')
      if (applied.code !== 0) {
        const noValid = /no valid patches in input/i.test(output)
        if (noValid && /^\*\*\*/m.test(patch)) {
          const done = applyCodexPatch(root, patch)
          log.info(
            { requestId: ctx.requestId, root, event: 'apply_patch.done' },
            'apply_patch done',
          )
          return result(done.join('\n') || 'patch applied successfully')
        }
        log.warn(
          { requestId: ctx.requestId, root, code: applied.code, event: 'apply_patch.failed' },
          'apply_patch rejected',
        )
        return result(
          hintOnInvalidPatch(output || `apply_patch failed with exit code ${applied.code}`),
          true,
        )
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
