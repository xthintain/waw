import { spawn } from 'node:child_process'
import { readFile, writeFile, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import type { CallToolResult } from '../../types.js'
import type { ToolRegistry } from '../../tool-registry.js'
import { resolvePathAgainstRoots } from '../resolve-path.js'
import {
  applyCodexPatch,
  looksLikeCodexPatch,
  sanitizeApplyPatchArgs,
} from '../apply-patch-text.js'
import { parsePatchFileEdits } from '../patch-edits.js'
import { jsonResult, textResult } from '../_result.js'
import { sliceReadFileContent } from '../read-file-slice.js'
import { resolveDesktopRoot, type DesktopRoot } from './root.js'

const MAX_PATCH_BYTES = 2 * 1024 * 1024

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Run `git apply` with the patch on stdin (unified diff path). */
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

export function registerDesktopFsTools(registry: ToolRegistry, root: DesktopRoot): void {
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
    async (args, ctx) => {
      const target = String(args.path ?? '')
      if (!target) return jsonResult({ error: 'path is required' }, true)
      const resolved = resolvePathAgainstRoots(resolveDesktopRoot(root, ctx.sessionId), target)
      if (!resolved.ok) return jsonResult({ error: resolved.reason }, true)
      try {
        const content = await readFile(resolved.path, 'utf8')
        const sliced = sliceReadFileContent(content, args)
        return jsonResult({ path: resolved.path, ...sliced })
      } catch (err) {
        return jsonResult({ error: errText(err), path: resolved.path }, true)
      }
    },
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
    async (args, ctx) => {
      const target = String(args.path ?? '')
      const content = String(args.content ?? '')
      if (!target) return jsonResult({ error: 'path is required' }, true)
      const resolved = resolvePathAgainstRoots(resolveDesktopRoot(root, ctx.sessionId), target)
      if (!resolved.ok) return jsonResult({ error: resolved.reason }, true)
      try {
        if (args.mkdir !== false) await mkdir(dirname(resolved.path), { recursive: true })
        await writeFile(resolved.path, content, 'utf8')
        return jsonResult({ path: resolved.path, bytes: Buffer.byteLength(content, 'utf8') })
      } catch (err) {
        return jsonResult({ error: errText(err), path: resolved.path }, true)
      }
    },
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
    async (args, ctx) => {
      const target = String(args.path ?? '')
      if (!target) return jsonResult({ error: 'path is required' }, true)
      const resolved = resolvePathAgainstRoots(resolveDesktopRoot(root, ctx.sessionId), target)
      if (!resolved.ok) return jsonResult({ error: resolved.reason }, true)
      try {
        const s = await stat(resolved.path)
        return jsonResult({
          path: resolved.path,
          size: s.size,
          isDir: s.isDirectory(),
          mode: s.mode.toString(8),
          modTime: s.mtime.toISOString(),
        })
      } catch (err) {
        return jsonResult({ error: errText(err), path: resolved.path }, true)
      }
    },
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
    async (args, ctx) => {
      const target = typeof args.path === 'string' && args.path ? args.path : '.'
      const includeHidden = args.includeHidden === true
      const resolved = resolvePathAgainstRoots(resolveDesktopRoot(root, ctx.sessionId), target)
      if (!resolved.ok) return jsonResult({ error: resolved.reason }, true)
      try {
        const names = await readdir(resolved.path)
        const entries = []
        for (const name of names) {
          if (name === '.' || name === '..' || (!includeHidden && name.startsWith('.'))) continue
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
        return jsonResult({ error: errText(err), path: resolved.path }, true)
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
      usage: '创建目录（递归）。',
      source: 'builtin',
      scope: 'workspace',
      category: 'fs',
    },
    async (args, ctx) => {
      const target = String(args.path ?? '')
      if (!target) return jsonResult({ error: 'path is required' }, true)
      const resolved = resolvePathAgainstRoots(resolveDesktopRoot(root, ctx.sessionId), target)
      if (!resolved.ok) return jsonResult({ error: resolved.reason }, true)
      try {
        await mkdir(resolved.path, { recursive: true })
        return jsonResult({ path: resolved.path })
      } catch (err) {
        return jsonResult({ error: errText(err), path: resolved.path }, true)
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
      usage:
        '清理工作区里的文件或目录；删目录时默认要求它为空，确需连内容一起删才传 recursive=true。',
      source: 'builtin',
      scope: 'workspace',
      category: 'fs',
    },
    async (args, ctx) => {
      const target = String(args.path ?? '')
      // Strict boolean: a provider that fails to honour the JSON schema may send
      // the string "false"; truthiness would then delete a whole tree.
      const recursive = args.recursive === true
      if (!target) return jsonResult({ error: 'path is required' }, true)
      const workspaceRoot = resolveDesktopRoot(root, ctx.sessionId)
      const resolved = resolvePathAgainstRoots(workspaceRoot, target)
      if (!resolved.ok) return jsonResult({ error: resolved.reason }, true)
      // Canonical comparison: a raw `===` misses `d:/workspace/waw` vs the
      // resolved `D:\workspace\waw` (case-insensitive Windows paths), and a
      // caller-controlled case change would then recurse-delete the root.
      // `relative` normalizes separators and compares case-insensitively on
      // win32; "" means the target IS the root.
      const base = resolve(workspaceRoot)
      const targetAbs = resolve(resolved.path)
      const relToRoot = relative(base, targetAbs)
      if (relToRoot === '') {
        return jsonResult({ error: 'cannot remove workspace root' }, true)
      }
      try {
        await rm(resolved.path, { recursive, force: false })
        return jsonResult({ path: resolved.path })
      } catch (err) {
        return jsonResult({ error: errText(err), path: resolved.path }, true)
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
      usage: '移动或重命名文件/目录。',
      source: 'builtin',
      scope: 'workspace',
      category: 'fs',
    },
    async (args, ctx) => {
      const from = String(args.from ?? '')
      const to = String(args.to ?? '')
      if (!from || !to) return jsonResult({ error: 'from and to are required' }, true)
      const workspaceRoot = resolveDesktopRoot(root, ctx.sessionId)
      const src = resolvePathAgainstRoots(workspaceRoot, from)
      if (!src.ok) return jsonResult({ error: src.reason }, true)
      const dst = resolvePathAgainstRoots(workspaceRoot, to)
      if (!dst.ok) return jsonResult({ error: dst.reason }, true)
      try {
        await mkdir(dirname(dst.path), { recursive: true })
        await rename(src.path, dst.path)
        return jsonResult({ from: src.path, to: dst.path })
      } catch (err) {
        return jsonResult({ error: errText(err), from: src.path, to: dst.path }, true)
      }
    },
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
    async (rawArgs, ctx): Promise<CallToolResult> => {
      const args = sanitizeApplyPatchArgs(rawArgs) as Record<string, unknown>
      let patch = String(args.patch ?? '')
      if (!patch.trim()) return textResult('patch is required', true)
      if (Buffer.byteLength(patch, 'utf8') > MAX_PATCH_BYTES) {
        return textResult(`patch exceeds ${MAX_PATCH_BYTES} bytes`, true)
      }
      if (!patch.endsWith('\n')) patch += '\n'
      const workspaceRoot = resolveDesktopRoot(root, ctx.sessionId)
      // The patch knows every file it touches; report them so the run's edit
      // ledger does not attribute a multi-file patch to its first header.
      const withEdits = (result: CallToolResult): CallToolResult => {
        const edits = parsePatchFileEdits(patch)
        return edits.length > 0 && !result.isError ? { ...result, edits } : result
      }
      try {
        if (looksLikeCodexPatch(patch)) {
          const done = applyCodexPatch(workspaceRoot, patch)
          return withEdits(textResult(done.join('\n') || 'patch applied successfully'))
        }
        let applied = await runGitApply(workspaceRoot, patch, ctx.signal)
        if (applied.code !== 0) {
          applied = await runGitApply(workspaceRoot, patch, ctx.signal, ['-p0'])
        }
        const output = [applied.stdout.trim(), applied.stderr.trim()].filter(Boolean).join('\n')
        if (applied.code !== 0) {
          const noValid = /no valid patches in input/i.test(output)
          if (noValid && /^\*\*\*/m.test(patch)) {
            const done = applyCodexPatch(workspaceRoot, patch)
            return withEdits(textResult(done.join('\n') || 'patch applied successfully'))
          }
          return textResult(
            hintOnInvalidPatch(output || `apply_patch failed with exit code ${applied.code}`),
            true,
          )
        }
        return withEdits(textResult(output || 'patch applied successfully'))
      } catch (err) {
        return textResult(`apply_patch failed: ${errText(err)}`, true)
      }
    },
  )
}
