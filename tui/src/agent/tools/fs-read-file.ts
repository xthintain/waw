// agent/tools/fs-read-file.ts — read a workspace file (path-fenced).
import { readFile } from 'node:fs/promises'
import { resolvePathAgainstRoots } from './resolve-path.js'
import type { ToolDefinition, ToolHandler } from '../types.js'
import type { ToolRegistry } from '../tool-registry.js'

export const FS_READ_TOOL = 'fs::read_file'

export const fsReadDefinition: ToolDefinition = {
  name: FS_READ_TOOL,
  description: '读取工作区内文件内容（相对或绝对路径，须在工作区根内）。',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  source: 'builtin',
  category: 'fs',
  scope: 'workspace',
}

export function createFsReadFileHandler(workspaceRoot: string): ToolHandler {
  return async (args) => {
    const target = typeof args.path === 'string' ? args.path : ''
    if (!target) return { content: [{ type: 'text', text: 'path is required' }], isError: true }
    const resolved = resolvePathAgainstRoots(workspaceRoot, target)
    if (!resolved.ok) return { content: [{ type: 'text', text: resolved.reason }], isError: true }
    try {
      const text = await readFile(resolved.path, 'utf8')
      return { content: [{ type: 'text', text }] }
    } catch (err) {
      return {
        content: [
          {
            type: 'text',
            text: `read failed: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        isError: true,
      }
    }
  }
}

export function registerFsReadFileTool(registry: ToolRegistry, workspaceRoot: string): void {
  registry.register(fsReadDefinition, createFsReadFileHandler(workspaceRoot))
}
