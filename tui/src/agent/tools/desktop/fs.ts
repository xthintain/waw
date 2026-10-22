import { readFile, writeFile, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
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
      name: 'fs::list_dir',
      description: '列出工作区内目录条目（name/isDir/size/mtime）。',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string', description: '目录路径，默认 .' } },
      },
      source: 'builtin',
      category: 'fs',
    },
    async (args) => {
      const target = typeof args.path === 'string' && args.path ? args.path : '.'
      const resolved = resolvePathAgainstRoots(workspaceRoot, target)
      if (!resolved.ok) return textResult(resolved.reason, true)
      try {
        const names = await readdir(resolved.path)
        const entries = []
        for (const name of names) {
          if (name === '.' || name === '..' || name.startsWith('.')) continue
          const full = join(resolved.path, name)
          try {
            const s = await stat(full)
            entries.push({
              name,
              isDir: s.isDirectory(),
              size: s.size,
              modTime: s.mtime.toISOString(),
            })
          } catch {
            entries.push({ name, isDir: false })
          }
        }
        return jsonResult({ path: resolved.path, entries })
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true)
      }
    },
  )

  registry.upsert(
    {
      name: 'fs::mkdir',
      description: '在工作区内创建目录（含父目录）。',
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
        await mkdir(resolved.path, { recursive: true })
        return textResult(`mkdir ${resolved.path}`)
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true)
      }
    },
  )

  registry.upsert(
    {
      name: 'fs::remove',
      description: '删除工作区内文件或目录。目录默认须为空；recursive=true 时递归删除。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          recursive: { type: 'boolean', description: '是否递归删除目录，默认 false' },
        },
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
      const root = workspaceRoot.replace(/\/+$/, '') || '/'
      if (resolved.path === root) return textResult('cannot remove workspace root', true)
      try {
        await rm(resolved.path, { recursive: Boolean(args.recursive), force: false })
        return textResult(`removed ${resolved.path}`)
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true)
      }
    },
  )

  registry.upsert(
    {
      name: 'fs::move',
      description: '在工作区内移动/重命名文件或目录。',
      inputSchema: {
        type: 'object',
        properties: {
          from: { type: 'string' },
          to: { type: 'string' },
        },
        required: ['from', 'to'],
      },
      source: 'builtin',
      category: 'fs',
    },
    async (args) => {
      const from = typeof args.from === 'string' ? args.from : ''
      const to = typeof args.to === 'string' ? args.to : ''
      if (!from || !to) return textResult('from and to are required', true)
      const src = resolvePathAgainstRoots(workspaceRoot, from)
      if (!src.ok) return textResult(src.reason, true)
      const dst = resolvePathAgainstRoots(workspaceRoot, to)
      if (!dst.ok) return textResult(dst.reason, true)
      try {
        await mkdir(dirname(dst.path), { recursive: true })
        await rename(src.path, dst.path)
        return textResult(`moved ${src.path} → ${dst.path}`)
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
