import { readFile } from 'node:fs/promises'
import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import { resolvePathAgainstRoots } from '../resolve-path.js'
import { jsonResult, textResult } from '../_result.js'

export function registerDesktopWorkspaceTools(
  registry: ToolRegistry,
  ports: DesktopToolPorts,
): void {
  registry.upsert(
    {
      name: 'workspace::switch',
      description: '切换工作区根（desktop：更新内存 ports；需重启 host 才全面生效时可先提示）。',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
      source: 'builtin',
      category: 'workspace',
    },
    async (args) => {
      const path = String(args.path ?? '').trim()
      if (!path) return textResult('path required', true)
      ;(ports as { workspaceRoot: string }).workspaceRoot = path
      return jsonResult({
        ok: true,
        workspaceRoot: path,
        note: 'desktop 会话内已记录；持久化请改 TUI 配置 / 重新打开项目。',
      })
    },
  )

  registry.upsert(
    {
      name: 'workspace::read_image',
      description: '读取工作区图片为 data URL 摘要（desktop：返回大小与路径，不做 OCR）。',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
      source: 'builtin',
      category: 'workspace',
    },
    async (args) => {
      const target = String(args.path ?? '')
      if (!target) return textResult('path required', true)
      const resolved = resolvePathAgainstRoots(ports.workspaceRoot, target)
      if (!resolved.ok) return textResult(resolved.reason, true)
      try {
        const buf = await readFile(resolved.path)
        const b64 = buf.toString('base64')
        const ext = resolved.path.split('.').pop()?.toLowerCase() ?? 'png'
        const mime =
          ext === 'jpg' || ext === 'jpeg'
            ? 'image/jpeg'
            : ext === 'gif'
              ? 'image/gif'
              : ext === 'webp'
                ? 'image/webp'
                : 'image/png'
        return jsonResult({
          path: resolved.path,
          bytes: buf.length,
          mime,
          dataUrlPreview: `data:${mime};base64,${b64.slice(0, 120)}…`,
          note: 'desktop 模式未接 OCR；完整 base64 过长已截断预览。',
        })
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true)
      }
    },
  )
}
