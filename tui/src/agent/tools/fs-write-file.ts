// agent/tools/fs-write-file.ts — write a workspace file (path-fenced; makes parent dirs).
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { resolvePathAgainstRoots } from './resolve-path.js'
import type { ToolDefinition, ToolHandler } from '../types.js'
import type { ToolRegistry } from '../tool-registry.js'

export const FS_WRITE_TOOL = 'fs::write_file'

export const fsWriteDefinition: ToolDefinition = {
  name: FS_WRITE_TOOL,
  description: '写入工作区内文件（自动创建父目录；相对或绝对路径须在工作区根内）。',
  inputSchema: {
    type: 'object',
    properties: { path: { type: 'string' }, content: { type: 'string' } },
    required: ['path', 'content'],
  },
  source: 'builtin',
  category: 'fs',
  scope: 'workspace',
}

export function createFsWriteFileHandler(workspaceRoot: string): ToolHandler {
  return async (args) => {
    const target = typeof args.path === 'string' ? args.path : ''
    const content = typeof args.content === 'string' ? args.content : ''
    if (!target) return { content: [{ type: 'text', text: 'path is required' }], isError: true }
    const resolved = resolvePathAgainstRoots(workspaceRoot, target)
    if (!resolved.ok) return { content: [{ type: 'text', text: resolved.reason }], isError: true }
    try {
      await mkdir(dirname(resolved.path), { recursive: true })
      await writeFile(resolved.path, content, 'utf8')
      return {
        content: [{ type: 'text', text: `wrote ${resolved.path} (${content.length} chars)` }],
      }
    } catch (err) {
      return {
        content: [
          {
            type: 'text',
            text: `write failed: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        isError: true,
      }
    }
  }
}

export function registerFsWriteFileTool(registry: ToolRegistry, workspaceRoot: string): void {
  registry.register(fsWriteDefinition, createFsWriteFileHandler(workspaceRoot))
}
