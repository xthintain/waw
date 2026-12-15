/**
 * The remote implementations of workspace-scoped tools.
 *
 * Each adapter is written against the provider's PRIMITIVES, so adding a tool
 * with `scope: 'workspace'` means adding one entry here — not editing a name set
 * in a desktop plugin, which is how new tools used to run on the wrong machine.
 *
 * `shell::exec` and `cmd::task` are deliberately absent: their handlers are
 * remote-aware and must keep the shell policy / approval path (`COMPOSED_REMOTE_TOOLS`).
 */
import { randomUUID } from 'node:crypto'
import type { CallToolResult, ToolContext } from '../types.js'
import type { RemoteWorkspace } from '../session-workspace.js'
import {
  applyCodexPatchWith,
  looksLikeCodexPatch,
  sanitizeApplyPatchArgs,
} from '../tools/apply-patch-text.js'
import { jsonResult, textResult } from '../tools/_result.js'
import { sliceReadFileContent } from '../tools/read-file-slice.js'
import { parsePatchFileEdits } from '../tools/patch-edits.js'
import {
  gitApplyCommand,
  mkdirCommand,
  moveCommand,
  patchFilePath,
  removeCommand,
  removeFileCommand,
} from './commands.js'
import { remoteFlavorOf } from './flavor.js'
import { isRemoteRoot, remoteRoots, resolveRemotePath } from './paths.js'
import type { RemotePrimitives } from './types.js'

const MAX_PATCH_BYTES = 2 * 1024 * 1024

type Adapter = (
  provider: RemotePrimitives,
  ws: RemoteWorkspace,
  args: Record<string, unknown>,
  ctx: ToolContext,
) => Promise<CallToolResult>

function rootsOf(ws: RemoteWorkspace): string[] {
  return remoteRoots(ws.root)
}

function resolve(ws: RemoteWorkspace, raw: unknown) {
  return resolveRemotePath(rootsOf(ws), String(raw ?? ''))
}

function isRoot(ws: RemoteWorkspace, path: string): boolean {
  return isRemoteRoot(rootsOf(ws), path)
}

async function execChecked(
  provider: RemotePrimitives,
  command: string,
  cwd: string,
  what: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await provider.exec(command, { cwd })
  if (result.exitCode === 0) return { ok: true }
  const detail = (result.stderr || result.stdout).trim().slice(0, 500)
  return {
    ok: false,
    error: `${what} 失败（exit ${result.exitCode}）${detail ? `：${detail}` : ''}`,
  }
}

const readFile: Adapter = async (provider, ws, args) => {
  const target = String(args.path ?? '')
  if (!target) return jsonResult({ error: 'path is required' }, true)
  const resolved = resolve(ws, target)
  if (!resolved.ok) return jsonResult({ error: resolved.reason }, true)
  try {
    const content = await provider.readFile(resolved.path)
    const sliced = sliceReadFileContent(content, args)
    return jsonResult({ path: resolved.path, ...sliced })
  } catch (err) {
    return jsonResult({ error: errText(err), path: resolved.path }, true)
  }
}

const writeFile: Adapter = async (provider, ws, args) => {
  const target = String(args.path ?? '')
  const content = String(args.content ?? '')
  if (!target) return jsonResult({ error: 'path is required' }, true)
  const resolved = resolve(ws, target)
  if (!resolved.ok) return jsonResult({ error: resolved.reason }, true)
  try {
    await provider.writeFile(resolved.path, content, { mkdir: args.mkdir !== false })
    return jsonResult({ path: resolved.path, bytes: Buffer.byteLength(content, 'utf8') })
  } catch (err) {
    return jsonResult({ error: errText(err), path: resolved.path }, true)
  }
}

const statPath: Adapter = async (provider, ws, args) => {
  const target = String(args.path ?? '')
  if (!target) return jsonResult({ error: 'path is required' }, true)
  const resolved = resolve(ws, target)
  if (!resolved.ok) return jsonResult({ error: resolved.reason }, true)
  try {
    return jsonResult(await provider.stat(resolved.path))
  } catch (err) {
    return jsonResult({ error: errText(err), path: resolved.path }, true)
  }
}

const listDir: Adapter = async (provider, ws, args) => {
  const target = String(args.path ?? '.')
  const resolved = resolve(ws, target)
  if (!resolved.ok) return jsonResult({ error: resolved.reason }, true)
  try {
    return jsonResult(await provider.listDir(resolved.path))
  } catch (err) {
    return jsonResult({ error: errText(err), path: resolved.path }, true)
  }
}

const mkdir: Adapter = async (provider, ws, args) => {
  const target = String(args.path ?? '')
  if (!target) return jsonResult({ error: 'path is required' }, true)
  const resolved = resolve(ws, target)
  if (!resolved.ok) return jsonResult({ error: resolved.reason }, true)
  const done = await execChecked(
    provider,
    mkdirCommand(remoteFlavorOf(ws.root), resolved.path),
    ws.root,
    'mkdir',
  )
  return done.ok ? jsonResult({ path: resolved.path }) : jsonResult({ error: done.error }, true)
}

const remove: Adapter = async (provider, ws, args) => {
  const target = String(args.path ?? '')
  if (!target) return jsonResult({ error: 'path is required' }, true)
  const resolved = resolve(ws, target)
  if (!resolved.ok) return jsonResult({ error: resolved.reason }, true)
  // The worker refuses this too; doing it here gives the model the reason before
  // a shell command is built, and keeps the check when the adapter is the caller.
  if (isRoot(ws, resolved.path)) {
    return jsonResult({ error: `不能删除远端工作区根：${resolved.path}` }, true)
  }
  const recursive = args.recursive === true
  const done = await execChecked(
    provider,
    removeCommand(remoteFlavorOf(ws.root), resolved.path, recursive),
    ws.root,
    'remove',
  )
  return done.ok ? jsonResult({ path: resolved.path }) : jsonResult({ error: done.error }, true)
}

const move: Adapter = async (provider, ws, args) => {
  const from = resolve(ws, String(args.from ?? ''))
  if (!from.ok) return jsonResult({ error: from.reason }, true)
  const to = resolve(ws, String(args.to ?? ''))
  if (!to.ok) return jsonResult({ error: to.reason }, true)
  const done = await execChecked(
    provider,
    moveCommand(remoteFlavorOf(ws.root), from.path, to.path),
    ws.root,
    'move',
  )
  return done.ok
    ? jsonResult({ from: from.path, to: to.path })
    : jsonResult({ error: done.error, from: from.path, to: to.path }, true)
}

const applyPatch: Adapter = async (provider, ws, rawArgs, ctx) => {
  const args = sanitizeApplyPatchArgs(rawArgs) as Record<string, unknown>
  let patch = String(args.patch ?? '')
  if (!patch.trim()) return textResult('patch is required', true)
  if (Buffer.byteLength(patch, 'utf8') > MAX_PATCH_BYTES) {
    return textResult(`patch exceeds ${MAX_PATCH_BYTES} bytes`, true)
  }
  if (!patch.endsWith('\n')) patch += '\n'
  const roots = rootsOf(ws)
  const root = roots[0] ?? ws.root
  const flavor = remoteFlavorOf(ws.root)
  // Same report as the local tool: the patch, not a path guess, names every
  // file and its own +/- lines.
  const withEdits = (result: CallToolResult): CallToolResult => {
    const edits = parsePatchFileEdits(patch)
    return edits.length > 0 && !result.isError ? { ...result, edits } : result
  }

  const applyCodex = async (): Promise<CallToolResult> => {
    const done = await applyCodexPatchWith(root, patch, {
      read: (path) => provider.readFile(path),
      write: (path, content) =>
        provider.writeFile(path, content, { mkdir: true }).then(() => undefined),
      remove: async (path) => {
        const result = await provider.exec(removeFileCommand(flavor, path), { cwd: root })
        if (result.exitCode !== 0) {
          throw new Error((result.stderr || result.stdout).trim() || 'delete failed')
        }
      },
    })
    return withEdits(textResult(done.join('\n') || 'patch applied successfully'))
  }

  try {
    if (looksLikeCodexPatch(patch)) return await applyCodex()
    // A unified diff is applied by git ON THE REMOTE HOST: the patch and the
    // files must be on the same machine, and the remote may have its own git.
    const id = randomUUID().slice(0, 8)
    const patchPath = patchFilePath(root, id)
    await provider.writeFile(patchPath, patch, { mkdir: false })
    try {
      const runApply = (extra: string[] = []) =>
        provider.exec(gitApplyCommand(flavor, root, patchPath, extra), {
          cwd: root,
          signal: ctx.signal,
        })
      const first = await runApply()
      let applied = first
      let output = [first.stdout.trim(), first.stderr.trim()].filter(Boolean).join('\n')
      // A patch that names files without the `a/` / `b/` prefix is parsed by
      // `-p1` as a path with no name; retry at `-p0` for exactly that failure.
      // A patch that simply does not apply is not a level problem — retrying it
      // would replace the useful reason ("patch does not apply") with a
      // misleading "b/file: No such file or directory".
      if (first.exitCode !== 0 && /no such file or directory/i.test(output)) {
        const retry = await runApply(['-p0'])
        applied = retry
        output = [
          first.stderr.trim() || first.stdout.trim(),
          retry.stdout.trim(),
          retry.stderr.trim(),
        ]
          .filter(Boolean)
          .join('\n')
      }
      if (applied.exitCode !== 0) {
        if (/no valid patches in input/i.test(output) && /^\*\*\*/m.test(patch)) {
          return await applyCodex()
        }
        return textResult(
          [
            output || `apply_patch failed with exit code ${applied.exitCode}`,
            'cmd::apply_patch 只有 patch 一个参数：标准 unified diff，或 Codex *** Begin Patch。',
            'JSON 参数里换行必须是真正的换行，不要写成两个字符 \\n。没有 --allow-empty。',
          ].join('\n'),
          true,
        )
      }
      return withEdits(textResult(output || 'patch applied successfully'))
    } finally {
      await provider
        .exec(removeFileCommand(flavor, patchPath), { cwd: root })
        .catch(() => undefined)
    }
  } catch (err) {
    return textResult(`apply_patch failed: ${errText(err)}`, true)
  }
}

function mimeOf(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? 'png'
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'gif') return 'image/gif'
  if (ext === 'webp') return 'image/webp'
  return 'image/png'
}

/**
 * `workspace::read_image` on a remote host.
 *
 * Desktop OCR is a host service with no model wired in, so the local handler
 * only inspects the file and explains that. Remotely we can still report the
 * real path, size and mime instead of hiding the tool from the conversation.
 */
const readImage: Adapter = async (provider, ws, args) => {
  const target = String(args.path ?? '')
  if (!target) return jsonResult({ error: 'path required' }, true)
  const resolved = resolve(ws, target)
  if (!resolved.ok) return jsonResult({ error: resolved.reason }, true)
  try {
    const st = await provider.stat(resolved.path)
    if (st.isDir) return jsonResult({ error: `不是文件：${resolved.path}` }, true)
    return jsonResult(
      {
        error: 'desktop has no vision OCR service',
        path: resolved.path,
        bytes: st.size,
        mime: mimeOf(resolved.path),
        hint: 'desktop 未内嵌 OCR 模型；请直接查看图片，或在本机用可用 OCR 工具处理后写入文本文件。',
      },
      true,
    )
  } catch (err) {
    return jsonResult({ error: errText(err), path: resolved.path }, true)
  }
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** The adapter table the router reads. Adding a workspace tool starts here. */
export const remoteAdapters: Record<string, Adapter> = {
  'fs::read_file': readFile,
  'fs::write_file': writeFile,
  'fs::stat_path': statPath,
  'fs::list_dir': listDir,
  'fs::mkdir': mkdir,
  'fs::remove': remove,
  'fs::move': move,
  'cmd::apply_patch': applyPatch,
  'workspace::read_image': readImage,
}
