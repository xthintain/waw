// code::syntax：项目内语法检查（tree-sitter WASM + luaparse），不依赖本机 CLI。
// 引擎失败时再可选 LSP / 编译器兜底。
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { ToolContext, ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import type { WorkspaceSettingsService } from '@desktop/settings/workspace-settings.service'
import { resolvePathAgainstRoots } from '@desktop/workspace/resolve-execution-roots'
import { layerLogger } from '@desktop/shared/logger'
import {
  SYNTAX_LANGS,
  SKIP_DIR_NAMES,
  buildCheckerArgv,
  checkerEnv,
  checkerLangForFile,
  detectSyntaxLang,
  fileMatchesLang,
  isSyntaxLang,
  formatMissingCompilerError,
  materializeCheckerCommand,
  resolveChecker,
  type SyntaxLang,
} from './syntax-check-languages'
import { queryLspDiagnostics, resolveLspBin, type LspQueryFn } from './syntax-check-lsp'
import { parseSourceInProcess } from './syntax-check-engine'
import { hasErrorDiagnostic, parseCheckerOutput, type SyntaxDiagnostic } from './syntax-check-parse'

const log = layerLogger('syntax-check', 'tool', 'basic')

const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_MAX_OUTPUT = 64 * 1024
const DEFAULT_MAX_FILES = 40

export const syntaxCheckTool: ToolDefinition = {
  name: 'code::syntax',
  description:
    'Syntax-check source files (rust, go, python, ts/js, java, c/c++, c#, lua) using in-process tree-sitter grammars bundled with the service. Optional LSP/compiler fallback. Returns diagnostics (file, line, column, message).',
  inputSchema: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description:
          'File or directory relative to workspace root. Directory walks supported languages (skips node_modules/dist/.git).',
      },
      language: {
        type: 'string',
        enum: [...SYNTAX_LANGS],
        description: 'Force language. Default: detect from extension.',
      },
    },
    required: ['path'],
  },
  usage:
    '改完代码后用 code::syntax 查语法。解析器打在 agent-service 里（tree-sitter），不依赖本机 rustc/tsc。path 给文件或目录；返回 JSON：ok + diagnostics（backend=parser|lsp|compiler）。',
  source: 'builtin',
  category: 'code',
}

function textResult(text: string, isError = false): CallToolResult {
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) }
}

function workspaceRoot(ctx: ToolContext, settings?: WorkspaceSettingsService): string {
  if (ctx.sandboxRoot) return ctx.sandboxRoot
  if (ctx.writableRoots?.[0]) return ctx.writableRoots[0]
  if (settings) return settings.peekWorkspaceRoot()
  return process.env.WORKSPACE_ROOT?.trim() || process.cwd()
}

export function collectSourceFiles(
  target: string,
  lang?: SyntaxLang,
  maxFiles = DEFAULT_MAX_FILES,
): { files: string[]; truncated: boolean } {
  const st = statSync(target)
  if (st.isFile()) {
    const detected = detectSyntaxLang(target)
    if (lang ? !fileMatchesLang(target, lang) : !detected) {
      return { files: [], truncated: false }
    }
    return { files: [target], truncated: false }
  }
  const files: string[] = []
  const walk = (dir: string): void => {
    if (files.length >= maxFiles) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (files.length >= maxFiles) return
      if (e.name.startsWith('.') || SKIP_DIR_NAMES.has(e.name)) continue
      const p = join(dir, e.name)
      if (e.isDirectory()) {
        walk(p)
        continue
      }
      if (!e.isFile()) continue
      const detected = detectSyntaxLang(p)
      if (!detected) continue
      if (lang && !fileMatchesLang(p, lang)) continue
      files.push(p)
    }
  }
  walk(target)
  return { files, truncated: files.length >= maxFiles }
}

export interface CheckerRunResult {
  stdout: string
  stderr: string
  exitCode: number | null
  timedOut: boolean
  spawnError?: string
}

export type CheckerRunner = (
  bin: string,
  argv: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) => Promise<CheckerRunResult>

export function runCheckerProcess(
  bin: string,
  argv: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<CheckerRunResult> {
  const timeoutMs = Number(process.env.SYNTAX_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS)
  const maxOutputBytes = Number(process.env.SYNTAX_MAX_OUTPUT ?? DEFAULT_MAX_OUTPUT)
  return new Promise((resolve) => {
    const child = spawn(bin, argv, { cwd, env, signal, windowsHide: true })
    const chunks: Buffer[] = []
    const errChunks: Buffer[] = []
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
    }, timeoutMs)
    const push = (buf: Buffer[], data: Buffer): void => {
      const used = buf.reduce((n, b) => n + b.length, 0)
      if (used >= maxOutputBytes) return
      const room = maxOutputBytes - used
      buf.push(data.length > room ? data.subarray(0, room) : data)
    }
    child.stdout?.on('data', (d: Buffer) => push(chunks, d))
    child.stderr?.on('data', (d: Buffer) => push(errChunks, d))
    child.on('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      resolve({
        stdout: '',
        stderr: err.message,
        exitCode: null,
        timedOut: false,
        spawnError: err.code,
      })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({
        stdout: Buffer.concat(chunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
        exitCode: code,
        timedOut,
      })
    })
  })
}

export function createSyntaxCheckHandler(opts?: {
  settings?: WorkspaceSettingsService
  run?: CheckerRunner
  resolveBin?: (lang: SyntaxLang) => string | null
  resolveLsp?: (lang: SyntaxLang) => { cmd: string; args: string[] } | null
  queryLsp?: LspQueryFn
  parseInProcess?: typeof parseSourceInProcess
}): ToolHandler {
  const run = opts?.run ?? runCheckerProcess
  const resolveBin = opts?.resolveBin
  const resolveLsp = opts?.resolveLsp ?? ((lang: SyntaxLang) => resolveLspBin(lang))
  const queryLsp = opts?.queryLsp ?? queryLspDiagnostics
  const parseInProcess = opts?.parseInProcess ?? parseSourceInProcess
  return async (args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    const rawPath = String(args.path ?? '').trim()
    log.info({ requestId, event: 'syntax.start', path: rawPath }, 'code::syntax start')
    const t0 = Date.now()
    if (!rawPath) return textResult('path required', true)

    const langRaw = String(args.language ?? '').trim()
    if (langRaw && !isSyntaxLang(langRaw)) {
      return textResult(`unsupported language: ${langRaw} (use ${SYNTAX_LANGS.join('|')})`, true)
    }
    const forcedLang = langRaw && isSyntaxLang(langRaw) ? langRaw : undefined

    const root = workspaceRoot(ctx, opts?.settings)
    const roots = ctx.writableRoots && ctx.writableRoots.length > 0 ? ctx.writableRoots : [root]
    const resolved = resolvePathAgainstRoots(roots, root, rawPath)
    if (!resolved.ok) return textResult(resolved.error, true)

    let collected: { files: string[]; truncated: boolean }
    try {
      collected = collectSourceFiles(resolved.path, forcedLang)
    } catch (err) {
      return textResult(err instanceof Error ? err.message : String(err), true)
    }
    if (collected.files.length === 0) {
      return textResult(
        JSON.stringify(
          {
            ok: false,
            filesChecked: 0,
            diagnostics: [],
            error: 'no supported source files (rust/go/python/ts/js/java/c/c++/c#/lua)',
          },
          null,
          2,
        ),
        true,
      )
    }

    const diagnostics: SyntaxDiagnostic[] = []
    const missingCheckers: string[] = []
    const filesChecked: string[] = []
    let timedOut = false
    const tmpDir = mkdtempSync(join(tmpdir(), 'waw-syntax-'))
    try {
      for (const file of collected.files) {
        const detected = forcedLang ?? detectSyntaxLang(file)
        if (!detected) continue
        const lang = checkerLangForFile(file, detected)
        let text: string | undefined
        try {
          text = readFileSync(file, 'utf8')
        } catch (err) {
          missingCheckers.push(`${file}: ${err instanceof Error ? err.message : String(err)}`)
          continue
        }
        const inProcess = await parseInProcess({ lang, file, text })
        if (inProcess) {
          filesChecked.push(file)
          diagnostics.push(...inProcess)
          continue
        }
        const lsp = resolveLsp(lang)
        if (lsp) {
          const lspDiags = await queryLsp({
            lang,
            file,
            root,
            signal: ctx.signal,
            cmd: lsp.cmd,
            args: lsp.args,
          })
          if (lspDiags) {
            filesChecked.push(file)
            diagnostics.push(...lspDiags)
            continue
          }
        }
        let bin: string | null = null
        let resolveError: string | undefined
        if (resolveBin) {
          bin = resolveBin(lang)
          if (!bin) resolveError = formatMissingCompilerError(lang)
        } else {
          const resolved = resolveChecker(lang)
          if (resolved.ok) bin = resolved.bin
          else resolveError = resolved.error
        }
        if (!bin) {
          const msg = resolveError ?? formatMissingCompilerError(lang)
          missingCheckers.push(msg)
          diagnostics.push({
            file,
            line: 1,
            column: 1,
            severity: 'error',
            message: msg,
            source: lang,
            backend: 'compiler',
          })
          continue
        }
        filesChecked.push(file)
        const built = buildCheckerArgv(lang, bin, file, tmpDir)
        const cmd = materializeCheckerCommand(lang, bin, built.argv)
        const result = await run(cmd.cmd, cmd.argv, root, checkerEnv(lang), ctx.signal)
        if (result.timedOut) timedOut = true
        if (
          result.spawnError === 'ENOENT' ||
          (result.exitCode === null && /ENOENT|not found/i.test(result.stderr))
        ) {
          diagnostics.push({
            file,
            line: 1,
            column: 1,
            severity: 'error',
            message: result.stderr,
            source: lang,
            backend: 'compiler',
          })
          continue
        }
        const parsed = parseCheckerOutput({
          lang,
          source: lang,
          file,
          stdout: result.stdout,
          stderr: result.stderr,
        }).map((d) => ({ ...d, backend: 'compiler' as const }))
        if (parsed.length) diagnostics.push(...parsed)
        else if (result.timedOut) {
          diagnostics.push({
            file,
            line: 1,
            column: 1,
            severity: 'error',
            message: 'syntax check timed out',
            source: lang,
            backend: 'compiler',
          })
        } else if (result.exitCode !== 0 || result.exitCode === null) {
          const fallback = [result.stderr, result.stdout].filter(Boolean).join('\n').trim()
          diagnostics.push({
            file,
            line: 1,
            column: 1,
            severity: 'error',
            message: (fallback || `checker exited ${result.exitCode}`).slice(0, 800),
            source: lang,
            backend: 'compiler',
          })
        }
      }
    } finally {
      try {
        rmSync(tmpDir, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }

    const ok = !timedOut && missingCheckers.length === 0 && !hasErrorDiagnostic(diagnostics)
    const payload = {
      ok,
      filesChecked: filesChecked.length,
      truncated: collected.truncated,
      missingCheckers: missingCheckers.length ? missingCheckers : undefined,
      diagnostics,
    }
    log.info(
      {
        requestId,
        event: ok ? 'syntax.done' : 'syntax.failed',
        ms: Date.now() - t0,
        files: filesChecked.length,
        diags: diagnostics.length,
      },
      'code::syntax done',
    )
    return textResult(JSON.stringify(payload, null, 2), !ok)
  }
}

export function registerSyntaxCheckTool(
  registry: ToolRegistry,
  settings?: WorkspaceSettingsService,
): void {
  registry.register(
    {
      ...syntaxCheckTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    createSyntaxCheckHandler({ settings }),
  )
}
