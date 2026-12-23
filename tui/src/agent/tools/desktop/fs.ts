import type { ToolRegistry } from '../../tool-registry.js'
import { rustOnlyHandler } from '../_result.js'
import type { DesktopRoot } from './root.js'

export function registerDesktopFsTools(registry: ToolRegistry, _root?: DesktopRoot): void {
  registry.upsert(
    {
      name: 'fs::read_file',
      description:
        '读取工作区内文件内容（支持 startLine/endLine 按行号分段读取与行号标注）。相对路径相对工作区根。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '文件路径（相对或绝对，须在可写根内）' },
          startLine: {
            type: 'integer',
            minimum: 1,
            description: '可选起始行号（从 1 开始，含）；仅传 startLine 时默认向后读 200 行',
          },
          endLine: {
            type: 'integer',
            minimum: 1,
            description: '可选结束行号（从 1 开始，含）',
          },
          lineNumbers: {
            type: 'boolean',
            description: '是否在每行前附带「行号: 」；传了行范围时默认 true，整文件读取默认 false',
          },
        },
        required: ['path'],
      },
      usage:
        '推荐优先用于读取工作区内文件：支持 startLine/endLine 按行号分段读取与 lineNumbers 行号标注，比 shell::exec 更轻快，且同轮多个只读调用会自动并发执行。改文件前先读一次确认现状，别凭记忆改写；超大文件建议用 startLine/endLine 分段读取。',
      source: 'builtin',
      scope: 'workspace',
      category: 'fs',
      readOnly: true,
    },
    rustOnlyHandler('fs::read_file'),
  )

  registry.upsert(
    {
      name: 'fs::write_file',
      description: '写入工作区内文件（默认创建父目录）。相对路径相对工作区根。',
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
      scope: 'workspace',
      category: 'fs',
    },
    rustOnlyHandler('fs::write_file'),
  )

  registry.upsert(
    {
      name: 'fs::stat_path',
      description: '对工作区内路径做 stat（size/isDir/mode/modTime）。',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
      usage:
        '读、改或删之前确认路径存在、是文件还是目录、多大；只想看目录里有什么就用 fs::list_dir。',
      source: 'builtin',
      scope: 'workspace',
      category: 'fs',
      readOnly: true,
    },
    rustOnlyHandler('fs::stat_path'),
  )

  registry.upsert(
    {
      name: 'fs::list_dir',
      description: '列出工作区内目录条目（name/isDir/size/modTime）。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '目录路径，默认 .' },
          includeHidden: {
            type: 'boolean',
            description: '是否包含以 . 开头的隐藏文件与目录，默认 false',
          },
        },
      },
      usage:
        '推荐优先用于摸清目录结构，再决定读或写哪个文件；需要查看 .github/.waw 等隐藏项时传 includeHidden=true；只确认单个路径的存在与类型用 fs::stat_path。',
      source: 'builtin',
      scope: 'workspace',
      category: 'fs',
      readOnly: true,
    },
    rustOnlyHandler('fs::list_dir'),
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
      usage: '创建目录（递归）。',
      source: 'builtin',
      scope: 'workspace',
      category: 'fs',
    },
    rustOnlyHandler('fs::mkdir'),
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
      usage:
        '清理工作区里的文件或目录；删目录时默认要求它为空，确需连内容一起删才传 recursive=true。',
      source: 'builtin',
      scope: 'workspace',
      category: 'fs',
    },
    rustOnlyHandler('fs::remove'),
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
      usage: '移动或重命名文件/目录。',
      source: 'builtin',
      scope: 'workspace',
      category: 'fs',
    },
    rustOnlyHandler('fs::move'),
  )

  registry.upsert(
    {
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
      scope: 'workspace',
      category: 'cmd',
    },
    rustOnlyHandler('cmd::apply_patch'),
  )
}
