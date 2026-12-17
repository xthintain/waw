import { readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, parse, relative, resolve, sep } from 'node:path'
import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import { getRemoteWorkspace, localWorkspace, setSessionWorkspace } from '../../session-workspace.js'
import { resolvePathAgainstRoots } from '../resolve-path.js'
import { callOcr } from '../../ocr/ocr-client.js'
import { loadOcrSettings } from '../../ocr/ocr-settings.js'
import { toolConfirmRequiredResult } from '../../approval.js'
import { jsonResult, textResult } from '../_result.js'

function compareKey(path: string): string {
  const value = resolve(path)
  return process.platform === 'win32' ? value.toLowerCase() : value
}

function isSamePath(a: string, b: string): boolean {
  return compareKey(a) === compareKey(b)
}

/** Is `child` equal to or inside `parent`? Both are resolved absolute paths. */
function isSameOrInside(parent: string, child: string): boolean {
  const rel = relative(compareKey(parent), compareKey(child))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

const POSIX_SUBTREE_BLOCKED = [
  '/etc',
  '/usr',
  '/bin',
  '/sbin',
  '/boot',
  '/dev',
  '/proc',
  '/sys',
  '/lib',
  '/lib32',
  '/lib64',
  '/root',
  '/run',
  '/System',
  '/Library',
]
const POSIX_EXACT_BLOCKED = ['/', '/home', '/Users', '/var', '/opt', '/srv', '/tmp']

function windowsBlockedDirs(): { subtrees: string[]; exact: string[] } {
  const env = process.env
  const subtrees = new Set<string>()
  for (const dir of [
    env.SystemRoot,
    env.windir,
    'C:\\Windows',
    env.ProgramFiles,
    env['ProgramFiles(x86)'],
    env.ProgramData,
    'C:\\Program Files',
    'C:\\Program Files (x86)',
    'C:\\ProgramData',
  ]) {
    if (dir && dir.trim()) subtrees.add(resolve(dir.trim()))
  }
  const exact = new Set<string>(['C:\\Users'])
  const home = resolve(homedir())
  exact.add(home)
  const parent = resolve(home, '..')
  if (!isSamePath(parent, home)) exact.add(parent)
  return { subtrees: [...subtrees], exact: [...exact] }
}

/** Why a directory is too broad to bind as a conversation workspace, or null when allowed. */
function unsafeWorkspaceReason(canonical: string): string | null {
  const parsed = parse(canonical)
  if (isSamePath(canonical, parsed.root))
    return 'refusing to switch workspace: target is the filesystem root'
  const home = resolve(homedir())
  if (isSamePath(canonical, home) || isSameOrInside(canonical, home)) {
    return 'refusing to switch workspace: target is the user home directory or one of its parents'
  }
  if (process.platform === 'win32') {
    const blocked = windowsBlockedDirs()
    for (const dir of blocked.subtrees) {
      if (isSameOrInside(dir, canonical)) {
        return `refusing to switch workspace: target is inside a system directory (${dir})`
      }
    }
    for (const dir of blocked.exact) {
      if (isSamePath(dir, canonical)) {
        return 'refusing to switch workspace: target is a system directory'
      }
    }
    return null
  }
  for (const dir of POSIX_SUBTREE_BLOCKED) {
    if (isSameOrInside(dir, canonical)) {
      return `refusing to switch workspace: target is inside a system directory (${dir})`
    }
  }
  for (const dir of POSIX_EXACT_BLOCKED) {
    if (isSamePath(dir, canonical)) {
      return `refusing to switch workspace: target is a system directory (${dir})`
    }
  }
  return null
}

export function workspaceSwitchConfirmPrompt(canonical: string): string {
  return (
    `Switch this conversation's workspace root to:\n${canonical}\n\n` +
    'File and shell tools in this conversation will operate in that directory from the ' +
    'next call on. Confirm this is the intended project directory.'
  )
}

function mimeOf(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? 'png'
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'gif') return 'image/gif'
  if (ext === 'webp') return 'image/webp'
  return 'image/png'
}

export function registerDesktopWorkspaceTools(
  registry: ToolRegistry,
  ports: DesktopToolPorts,
): void {
  // Contract aligned with services/agent-service switch-workspace.tool.ts.
  // Desktop has no multi-workspace project store: `path` switches the live
  // root (validated), `workspaceId` is rejected with the same wording as web.
  registry.upsert(
    {
      name: 'workspace::switch',
      description:
        '切换本机工作区根目录；目标必须是已存在的目录。绑定远程工作区的会话不能切换（会明确报错），直接在远程根内操作。',
      inputSchema: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description:
              '目标根目录（绝对路径，或相对当前根）。命中既有工作区 primaryRoot 则复用；否则新建工作区并迁入（与 workspaceId 二选一）。',
          },
          workspaceName: {
            type: 'string',
            description: '可选。新建工作区的显示名；缺省取 path 的 basename。',
          },
          workspaceId: {
            type: 'string',
            description: '目标工作区 Project id（与 path 二选一）。desktop 不支持。',
          },
          reason: { type: 'string', description: '切换原因（可选）' },
        },
        required: [],
      },
      usage: '切换工作区根：传 path（已存在目录）；desktop 不支持 workspaceId。',
      source: 'builtin',
      category: 'workspace',
    },
    async (args, ctx) => {
      // A remote conversation's shell/fs tools ignore the local root: pretending
      // to switch would report success while every later call still ran remotely.
      const bound = getRemoteWorkspace(ctx.sessionId)
      if (bound) {
        return textResult(
          `当前会话绑定远程工作区 ssh://${bound.sshHost}${bound.root}；workspace::switch 只切换本机根，无法改变远程绑定。请直接在这个远程工作区里操作，或由用户切换/清除项目后再试。`,
          true,
        )
      }
      const pathRaw = String(args.path ?? '').trim()
      const targetWorkspaceId = String(args.workspaceId ?? '').trim()
      if (!pathRaw && !targetWorkspaceId) return textResult('path or workspaceId is required', true)
      if (pathRaw && targetWorkspaceId) {
        return textResult('provide either path or workspaceId, not both', true)
      }
      if (targetWorkspaceId) {
        return textResult('workspaceId requires multi-workspace mode (WAW_MULTI_WORKSPACE)', true)
      }
      const current = ports.rootFor(ctx.sessionId)
      let next = isAbsolute(pathRaw) ? resolve(pathRaw) : resolve(current, pathRaw)
      try {
        const st = await stat(next)
        if (!st.isDirectory()) return textResult(`not a directory: ${next}`, true)
        // Symlinks are resolved BEFORE the checks and before the confirmation, so
        // a link pointing at `/etc` (or the home directory) is judged by what it
        // actually reaches and the user sees the real path they approve.
        next = await realpath(next)
      } catch {
        return textResult(`directory not found: ${next}`, true)
      }
      const refused = unsafeWorkspaceReason(next)
      if (refused) return textResult(refused, true)
      if (!ctx.confirmApproved) {
        return toolConfirmRequiredResult('workspace::switch', workspaceSwitchConfirmPrompt(next))
      }
      // Filed against THIS conversation, like a project binding from the
      // sidebar: switching one chat's root must not move another chat's tools.
      // fs/shell/code/web handlers look the root up per call, so the change
      // reaches the next call in this session and no host restart is needed.
      setSessionWorkspace(ctx.sessionId, localWorkspace(next))
      return jsonResult({
        ok: true,
        workspaceRoot: next,
        name: String(args.workspaceName ?? '').trim() || basename(next),
        note: '本会话已切换；新对话仍以 TUI 配置的 workspaceRoot 或所选项目为准。',
      })
    },
  )

  registry.upsert(
    {
      name: 'workspace::read_image',
      description:
        '读取图片中的文字（vision OCR）。用于工作区图片，或 browser_use 截图保存后的路径。' +
        '每次识别为全新对话；固定关闭 thinking。需 OCR_API_KEY（未配置时工具会明确报出）。' +
        '用户聊天上传的图片由系统作为 image_url 直送聊天模型；截图等落盘图片请主动调用本工具。',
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
        '读取图片文字（vision OCR）；用于工作区图片或 browser_use 截图。每次识别为全新对话、固定关 thinking。' +
        '纯图形图片返回空文字；输出被截断时看 finishReason。',
      source: 'builtin',
      scope: 'workspace',
      category: 'workspace',
    },
    async (args, ctx) => {
      const target = String(args.path ?? '')
      if (!target) return jsonResult({ error: 'path required' }, true)
      const resolved = resolvePathAgainstRoots(ports.rootFor(ctx.sessionId), target)
      if (!resolved.ok) return jsonResult({ error: resolved.reason }, true)
      const settings = loadOcrSettings()
      if ('error' in settings) {
        // No key is the ordinary state of a machine that never used OCR. Say how
        // to fix it — and still report the file, so the caller is not left
        // wondering whether the path was even valid.
        try {
          const buf = await readFile(resolved.path)
          return jsonResult(
            {
              error: settings.error,
              path: resolved.path,
              bytes: buf.length,
              mime: mimeOf(resolved.path),
            },
            true,
          )
        } catch (err) {
          return jsonResult(
            { error: err instanceof Error ? err.message : String(err), path: resolved.path },
            true,
          )
        }
      }
      const prompt = String(args.prompt ?? '').trim() || settings.defaultPrompt
      const model = String(args.model ?? '').trim() || settings.model
      const detail = String(args.detail ?? '').trim() || undefined
      try {
        const result = await callOcr({
          settings,
          imagePath: resolved.path,
          prompt,
          model,
          ...(detail ? { detail } : {}),
          signal: ctx.signal,
        })
        return jsonResult({
          path: resolved.path,
          model: result.model,
          // Not `max_tokens`-capped by us: the provider returns what it returns,
          // and a truncated OCR is reported as such by `finishReason`.
          text: result.text,
          ...(result.finishReason ? { finishReason: result.finishReason } : {}),
          ...(result.usage.totalTokens !== undefined ? { usage: result.usage } : {}),
          ...(result.warning ? { warning: result.warning } : {}),
          ...(result.text ? {} : { note: 'OCR 未识别到文字（图片可能是纯图形）。' }),
        })
      } catch (err) {
        return jsonResult(
          {
            error: err instanceof Error ? err.message : String(err),
            path: resolved.path,
            hint: '检查 OCR_API_KEY / OCR_BASE_URL / OCR_MODEL；或直接用 shell::exec 调本机 OCR 工具。',
          },
          true,
        )
      }
    },
  )
}
