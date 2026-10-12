// read_image：工作区/截图图片 OCR；每次新对话；固定关 thinking；SQLite 存 30 分钟。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { WorkspaceSettingsService } from '@desktop/settings/workspace-settings.service'
import type { ToolHandler, ToolRegistry } from './tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids'
import { resolvePathAgainstRoots } from '@desktop/workspace/resolve-execution-roots'
import { runReadImageOcr, type RunReadImageOcrInput } from '@desktop/ocr/run-read-image-ocr'
import type { OcrSettingsLoader } from '@desktop/ocr/resolve-ocr-settings'
import type { LlmHubService } from '@desktop/llm-hub/llm-hub.service'
import { ocrSettingsLoaderForHub } from '@desktop/ocr/resolve-ocr-settings'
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
  description:
    '读取图片中的文字（vision OCR）。用于工作区图片，或 browser_use 截图保存后的路径。' +
    '每次识别为全新对话；固定关闭 thinking；结果写入本地 SQLite（默认 30 分钟）。需 OCR_API_KEY。' +
    '用户聊天上传的图片会在本工具启用时由系统自动 OCR 并注入；禁用本工具后发图不再 OCR，改为把 image_url 直送聊天模型。截图请主动调用本工具。',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '图片路径（相对或绝对，须在可写根内）' },
      prompt: {
        type: 'string',
        description: '可选自定义 OCR 提示；默认提取全部可见文字并保持阅读顺序',
      },
      model: {
        type: 'string',
        description:
          '可选覆盖 OCR_MODEL（如 qwen35-a3b-64k / qwen35-a3b-128k）；max_tokens 随模型上下文',
      },
      detail: {
        type: 'string',
        description: 'image_url.detail：auto | low | high（默认 auto）',
      },
    },
    required: ['path'],
  },
  usage:
    '读取图片文字（vision OCR）；用于工作区图片或 browser_use 截图。每次识别为全新对话、固定关 thinking。',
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
