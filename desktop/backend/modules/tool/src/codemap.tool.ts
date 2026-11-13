// code::map：把本机 codemap CLI 接到内置工具。只读结构/依赖/影响面，不执行任意 shell。
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { ToolContext, ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import type { WorkspaceSettingsService } from '@desktop/settings/workspace-settings.service'
import { resolvePathAgainstRoots } from '@desktop/workspace/resolve-execution-roots'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('codemap', 'tool', 'basic')

const ACTIONS = ['structure', 'deps', 'importers', 'diff'] as const
export type CodemapAction = (typeof ACTIONS)[number]

const DEFAULT_EXCLUDE = 'node_modules,dist,.git,coverage,.turbo,.codemap'
const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_MAX_OUTPUT = 64 * 1024

const isWin = process.platform === 'win32'

/** win32：可执行多为 .exe（Go install / 原生构建）；无扩展名裸文件在 Windows 不可 spawn，不作候选。 */
function nativeCandidates(p: string): string[] {
  if (!isWin) return [p]
  if (p.toLowerCase().endsWith('.exe')) return [p]
  return [p, `${p}.exe`]
}

export const CODEMAP_BIN_CANDIDATES = [
  ...(process.env.CODEMAP_BIN?.trim() ? nativeCandidates(process.env.CODEMAP_BIN.trim()) : []),
  ...nativeCandidates(join(homedir(), '.local/bin/codemap')),
  ...(process.env.GOBIN?.trim() ? nativeCandidates(join(process.env.GOBIN.trim(), 'codemap')) : []),
  ...nativeCandidates(join(homedir(), 'go', 'bin', 'codemap')),
  '/usr/local/bin/codemap',
  '/usr/bin/codemap',
].filter((p): p is string => Boolean(p))

export const codemapTool: ToolDefinition = {
  name: 'code::map',
  description:
    'Map the current workspace with the local codemap CLI: directory tree, import/dependency flow, who-imports-a-file, or git diff vs a ref. Read-only. Prefer this over shell::exec for structure questions.',
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: [...ACTIONS],
        description:
          'structure = tree (default); deps = import/function flow; importers = who depends on file; diff = changed files vs ref',
      },
      path: {
        type: 'string',
        description: 'Subdirectory or file to analyze (relative to workspace root). Default: root.',
      },
      file: {
        type: 'string',
        description: 'Required for importers: relative path of the file to check.',
      },
      depth: {
        type: 'number',
        description: 'Tree / reverse-dep depth. structure default 4; importers default 2.',
      },
      ref: {
        type: 'string',
        description: 'Git ref for diff (default main).',
      },
      exclude: {
        type: 'string',
        description: `Extra exclude patterns, comma-separated. Always includes ${DEFAULT_EXCLUDE}.`,
      },
      only: {
        type: 'string',
        description: 'Only these extensions, comma-separated, e.g. ts,tsx.',
      },
      json: {
        type: 'boolean',
        description: 'Ask CLI for JSON output when supported.',
      },
    },
  },
  usage:
    '查仓库结构/依赖/影响面时用 code::map，不要用 shell 跑 codemap。structure 看目录；deps 看 import 流；改某文件前 importers+file；大改前 diff。',
  source: 'builtin',
  category: 'code',
}

function textResult(text: string, isError = false): CallToolResult {
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) }
}

export function resolveCodemapBin(candidates = CODEMAP_BIN_CANDIDATES): string | null {
  for (const p of candidates) {
    if (p && existsSync(p)) return p
  }
  return null
}

export function mergeExclude(extra?: string): string {
  const parts = [
    ...DEFAULT_EXCLUDE.split(','),
    ...(extra ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  ]
  return [...new Set(parts)].join(',')
}

export function buildCodemapArgv(opts: {
  action: CodemapAction
  target: string
  file?: string
  depth?: number
  ref?: string
  exclude?: string
  only?: string
  json?: boolean
}): string[] {
  const argv: string[] = []
  if (opts.action === 'deps') argv.push('--deps')
  if (opts.action === 'diff') {
    argv.push('--diff')
    argv.push('--ref', opts.ref?.trim() || 'main')
  }
  if (opts.action === 'importers') {
    argv.push('--importers', opts.file!)
  }
  const depth = opts.depth
  if (depth != null && Number.isFinite(depth) && depth > 0) {
    argv.push('--depth', String(Math.min(Math.floor(depth), 32)))
  } else if (opts.action === 'structure') {
    argv.push('--depth', '4')
  } else if (opts.action === 'importers') {
    argv.push('--depth', '2')
  }
  argv.push('--exclude', mergeExclude(opts.exclude))
  if (opts.only?.trim()) argv.push('--only', opts.only.trim())
  if (opts.json) argv.push('--json')
  argv.push(opts.target)
  return argv
}

export interface CodemapRunResult {
  stdout: string
  stderr: string
  exitCode: number | null
  timedOut: boolean
  truncated: boolean
}

export type CodemapRunner = (
  bin: string,
  argv: string[],
  cwd: string,
  signal: AbortSignal,
) => Promise<CodemapRunResult>

function workspaceRoot(ctx: ToolContext, settings?: WorkspaceSettingsService): string {
  if (ctx.sandboxRoot) return ctx.sandboxRoot
  if (ctx.writableRoots?.[0]) return ctx.writableRoots[0]
  if (settings) return settings.peekWorkspaceRoot()
  return process.env.WORKSPACE_ROOT?.trim() || process.cwd()
}

export function runCodemapProcess(
  bin: string,
  argv: string[],
  cwd: string,
  signal: AbortSignal,
): Promise<CodemapRunResult> {
  const timeoutMs = Number(process.env.CODEMAP_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS)
  const maxOutputBytes = Number(process.env.CODEMAP_MAX_OUTPUT ?? DEFAULT_MAX_OUTPUT)
  // PATH 前缀：本机 bin 位（~/.local/bin + Go bin，Go install 产 codemap.exe）；
  // 分隔符用 node:path delimiter 平台化（win32 ; / POSIX :）
  const goBin = process.env.GOBIN?.trim() || join(homedir(), 'go', 'bin')
  const pathPrefix = `${join(homedir(), '.local', 'bin')}${delimiter}${goBin}${delimiter}`
  return new Promise((resolve) => {
    const child = spawn(bin, argv, {
      cwd,
      env: { ...process.env, PATH: `${pathPrefix}${process.env.PATH ?? ''}` },
      signal,
      windowsHide: true,
    })
    const chunks: Buffer[] = []
    const errChunks: Buffer[] = []
    let truncated = false
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
    }, timeoutMs)
    const push = (buf: Buffer[], data: Buffer): void => {
      const used = buf.reduce((n, b) => n + b.length, 0)
      if (used >= maxOutputBytes) {
        truncated = true
        return
      }
      const room = maxOutputBytes - used
      buf.push(data.length > room ? data.subarray(0, room) : data)
      if (data.length > room) truncated = true
    }
    child.stdout?.on('data', (d: Buffer) => push(chunks, d))
    child.stderr?.on('data', (d: Buffer) => push(errChunks, d))
    child.on('error', (err) => {
      clearTimeout(timer)
      resolve({
        stdout: '',
        stderr: err.message,
        exitCode: null,
        timedOut: false,
        truncated: false,
      })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({
        stdout: Buffer.concat(chunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
        exitCode: code,
        timedOut,
        truncated,
      })
    })
  })
}

export function createCodemapHandler(opts?: {
  settings?: WorkspaceSettingsService
  bin?: string | null
  run?: CodemapRunner
}): ToolHandler {
  const run = opts?.run ?? runCodemapProcess
  return async (args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    const actionRaw = String(args.action ?? 'structure').trim() || 'structure'
    const action = ACTIONS.includes(actionRaw as CodemapAction)
      ? (actionRaw as CodemapAction)
      : null
    log.info({ requestId, event: 'codemap.start', action: actionRaw }, 'code::map start')
    const t0 = Date.now()
    if (!action) {
      return textResult(`invalid action: ${actionRaw} (use ${ACTIONS.join('|')})`, true)
    }
    if (action === 'importers' && !String(args.file ?? '').trim()) {
      return textResult('importers requires file (relative path of the source file)', true)
    }

    const root = workspaceRoot(ctx, opts?.settings)
    const roots = ctx.writableRoots && ctx.writableRoots.length > 0 ? ctx.writableRoots : [root]
    const rawPath = String(args.path ?? '').trim()
    let target = root
    if (rawPath) {
      const resolved = resolvePathAgainstRoots(roots, root, rawPath)
      if (!resolved.ok) return textResult(resolved.error, true)
      target = resolved.path
    }

    const bin = opts?.bin !== undefined ? opts.bin : resolveCodemapBin()
    if (!bin) {
      return textResult(
        'codemap CLI not found. Install to ~/.local/bin/codemap or set CODEMAP_BIN.',
        true,
      )
    }

    const depth =
      typeof args.depth === 'number' && Number.isFinite(args.depth) ? args.depth : undefined
    const argv = buildCodemapArgv({
      action,
      target,
      file: String(args.file ?? '').trim() || undefined,
      depth,
      ref: String(args.ref ?? '').trim() || undefined,
      exclude: String(args.exclude ?? '').trim() || undefined,
      only: String(args.only ?? '').trim() || undefined,
      json: args.json === true,
    })
    const result = await run(bin, argv, root, ctx.signal)
    const body = [result.stdout.trim(), result.stderr.trim()]
      .filter(Boolean)
      .join('\n--- stderr ---\n')
    const suffix = [result.timedOut ? '[timed out]' : '', result.truncated ? '[truncated]' : '']
      .filter(Boolean)
      .join(' ')
    const text = [body || '(empty)', suffix].filter(Boolean).join('\n')
    const isError = result.timedOut || result.exitCode !== 0
    log.info(
      {
        requestId,
        event: isError ? 'codemap.failed' : 'codemap.done',
        action,
        ms: Date.now() - t0,
        exitCode: result.exitCode,
      },
      'code::map done',
    )
    return textResult(text, isError)
  }
}

export function registerCodemapTool(
  registry: ToolRegistry,
  settings?: WorkspaceSettingsService,
): void {
  registry.register(
    {
      ...codemapTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    createCodemapHandler({ settings }),
  )
}
