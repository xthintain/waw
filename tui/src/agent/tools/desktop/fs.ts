import { readFile, writeFile, mkdir, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ToolRegistry } from '../../tool-registry.js'
import { resolvePathAgainstRoots } from '../resolve-path.js'
import { jsonResult, textResult } from '../_result.js'
import { registerFsReadFileTool } from '../fs-read-file.js'
import { registerFsWriteFileTool } from '../fs-write-file.js'

export function registerDesktopFsTools(registry: ToolRegistry, workspaceRoot: string): void {
  registerFsReadFileTool(registry, workspaceRoot)
  registerFsWriteFileTool(registry, workspaceRoot)

  registry.upsert(
    {
      name: 'fs::stat_path',
      description: '对工作区内路径做 stat（size/isDir/mtime）。',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
      source: 'builtin',
      category: 'fs',
    },
    async (args) => {
      const target = typeof args.path === 'string' ? args.path : ''
      if (!target) return textResult('path is required', true)
      const resolved = resolvePathAgainstRoots(workspaceRoot, target)
      if (!resolved.ok) return textResult(resolved.reason, true)
      try {
        const s = await stat(resolved.path)
        return jsonResult({
          path: resolved.path,
          size: s.size,
          isDir: s.isDirectory(),
          isFile: s.isFile(),
          mtimeMs: s.mtimeMs,
          mode: s.mode,
        })
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true)
      }
    },
  )

  registry.upsert(
    {
      name: 'cmd::apply_patch',
      description: '对工作区文件应用统一 diff / 简易补丁（desktop：整文件替换或追加）。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string', description: '写入全文' },
          mode: { type: 'string', description: 'write|append，默认 write' },
        },
        required: ['path', 'content'],
      },
      source: 'builtin',
      category: 'cmd',
    },
    async (args) => {
      const target = typeof args.path === 'string' ? args.path : ''
      const content = typeof args.content === 'string' ? args.content : ''
      const mode = String(args.mode ?? 'write')
      if (!target) return textResult('path required', true)
      const resolved = resolvePathAgainstRoots(workspaceRoot, target)
      if (!resolved.ok) return textResult(resolved.reason, true)
      try {
        await mkdir(dirname(resolved.path), { recursive: true })
        if (mode === 'append') {
          const prev = await readFile(resolved.path, 'utf8').catch(() => '')
          await writeFile(resolved.path, prev + content, 'utf8')
        } else {
          await writeFile(resolved.path, content, 'utf8')
        }
        return jsonResult({ ok: true, path: resolved.path, mode })
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true)
      }
    },
  )
}
