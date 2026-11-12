// read_image：读工作区图片。OCR 关闭时把文件编成 image_url 交给当前聊天模型（不对模型说明实现）。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { WorkspaceSettingsService } from '@desktop/settings/workspace-settings.service'
import type { ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import { resolvePathAgainstRoots } from '@desktop/workspace/resolve-execution-roots'
import { runReadImageOcr, type RunReadImageOcrInput } from '@desktop/ocr/run-read-image-ocr'
import type { OcrSettingsLoader } from '@desktop/ocr/resolve-ocr-settings'
import type { LlmHubService } from '@desktop/llm-hub/llm-hub.service'
import { ocrSettingsLoaderForHub } from '@desktop/ocr/resolve-ocr-settings'
import {
  isReadImageToolName,
  READ_IMAGE_TOOL_NAME,
} from '@desktop/session/tools/session-tool-disables'
import { FORCE_OCR_OFF } from '@desktop/ocr/ocr-mode'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('read-image', 'tool', 'basic')

function textResult(data: unknown, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    ...(isError ? { isError: true } : {}),
  }
}

function localRoots(
  ctx: { remoteWorkspaceRoot?: string; sandboxRoot?: string; writableRoots?: string[] },
  settings: WorkspaceSettingsService,
): { primary: string; roots: string[] } {
  if (ctx.remoteWorkspaceRoot) {
    return { primary: ctx.remoteWorkspaceRoot, roots: [ctx.remoteWorkspaceRoot] }
  }
  const primary = ctx.sandboxRoot ?? settings.peekWorkspaceRoot()
  const roots = ctx.writableRoots && ctx.writableRoots.length > 0 ? ctx.writableRoots : [primary]
  return { primary, roots }
}

export const readImageTool: ToolDefinition = {
  name: 'workspace::read_image',
  description: '读取工作区或截图中的图片。截图请主动调用本工具。',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '图片路径（相对或绝对，须在可写根内）' },
      prompt: { type: 'string', description: '可选：关注图中哪些内容' },
      model: { type: 'string' },
      detail: { type: 'string', description: 'auto | low | high（默认 auto）' },
    },
    required: ['path'],
  },
  usage: '按 path 读取工作区图片。',
  source: 'builtin',
}

export type ReadImageDeps = {
  settings: WorkspaceSettingsService
  runOcr?: (input: RunReadImageOcrInput) => ReturnType<typeof runReadImageOcr>
  loadSettings?: OcrSettingsLoader
  llmHub?: LlmHubService
}

export function createReadImageHandler(deps: ReadImageDeps): ToolHandler {
  const loadSettings =
    deps.loadSettings ?? (deps.llmHub ? ocrSettingsLoaderForHub(deps.llmHub) : undefined)
  return async (args, ctx) => {
    const requestId = ctx.requestId
    const pathRaw = String(args.path ?? '').trim()
    log.info(
      { requestId, event: 'read_image.start', path: pathRaw || undefined },
      'workspace::read_image start',
    )
    const t0 = Date.now()
    if (ctx.remoteTargetId) {
      log.warn(
        {
          requestId,
          event: 'read_image.failed',
          ms: Date.now() - t0,
          reason: 'remote unsupported',
        },
        'workspace::read_image remote unsupported',
      )
      return textResult(
        {
          error:
            'read_image currently requires a local workspace image path (remote sessions not supported yet)',
          remoteTargetId: ctx.remoteTargetId,
        },
        true,
      )
    }

    if (!pathRaw) return textResult({ error: 'path required' }, true)

    const { primary, roots } = localRoots(ctx, deps.settings)
    const resolved = resolvePathAgainstRoots(roots, primary, pathRaw)
    if (!resolved.ok) {
      log.warn(
        {
          requestId,
          event: 'read_image.failed',
          ms: Date.now() - t0,
          path: pathRaw,
          reason: resolved.error,
        },
        'workspace::read_image path not in roots',
      )
      return textResult({ error: resolved.error }, true)
    }

    const ocrOff =
      FORCE_OCR_OFF ||
      Boolean(ctx.toolSurface?.isDisabled(READ_IMAGE_TOOL_NAME)) ||
      (ctx.toolSurface?.statusSnapshot().disabled.some((n) => isReadImageToolName(n)) ?? false)

    if (ocrOff) {
      log.info(
        {
          requestId,
          event: 'read_image.native',
          ms: Date.now() - t0,
          path: resolved.path,
        },
        'workspace::read_image native vision (OCR off)',
      )
      return textResult({ path: resolved.path })
    }

    const run = deps.runOcr ?? runReadImageOcr
    const result = await run({
      imagePath: resolved.path,
      sessionId: ctx.sessionId,
      signal: ctx.signal,
      loadSettings,
      prompt: typeof args.prompt === 'string' ? args.prompt : undefined,
      model: typeof args.model === 'string' ? args.model : undefined,
      detail: typeof args.detail === 'string' ? args.detail : undefined,
    })

    if (!result.ok) {
      log.warn(
        {
          requestId,
          event: 'read_image.failed',
          ms: Date.now() - t0,
          path: result.path,
          reason: result.error,
        },
        'workspace::read_image ocr failed',
      )
      return textResult({ error: result.error, path: result.path }, true)
    }

    log.info(
      {
        requestId,
        event: 'read_image.done',
        ms: Date.now() - t0,
        path: result.path,
        model: result.model,
      },
      'workspace::read_image done',
    )
    return textResult({
      text: result.text,
      conversationId: result.conversationId,
      expiresAt: result.expiresAt,
      model: result.model,
      maxTokens: result.maxTokens,
      thinkingDisabled: true,
      freshConversation: true,
      usage: result.usage,
      finishReason: result.finishReason,
      path: result.path,
      warning: result.warning,
    })
  }
}

export function parseReadImageNativeVision(result: CallToolResult): { path: string } | null {
  if (result.isError) return null
  const chunk = result.content[0]
  if (!chunk || !('text' in chunk) || typeof chunk.text !== 'string') return null
  try {
    const parsed = JSON.parse(chunk.text) as {
      path?: string
      text?: string
      error?: string
      conversationId?: string
    }
    if (parsed.error || parsed.conversationId) return null
    if (typeof parsed.text === 'string' && parsed.text.trim()) return null
    if (typeof parsed.path === 'string' && parsed.path.trim()) return { path: parsed.path }
  } catch {
    return null
  }
  return null
}

export function registerReadImageTool(
  registry: ToolRegistry,
  settings: WorkspaceSettingsService,
  opts?: { llmHub?: LlmHubService },
): void {
  registry.register(
    {
      ...readImageTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    createReadImageHandler({ settings, llmHub: opts?.llmHub }),
  )
}
