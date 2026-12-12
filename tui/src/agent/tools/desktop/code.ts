import { readFile, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { ToolRegistry } from '../../tool-registry.js'
import { runShell, shellQuote } from '../../run-shell.js'
import { resolveShellTarget, type ShellTarget } from '../../shell-target.js'
import { resolvePathAgainstRoots } from '../resolve-path.js'
import {
  SKIP_DIR_NAMES,
  SYNTAX_LANGS,
  detectSyntaxLang,
  fileMatchesLang,
  isSyntaxLang,
  type SyntaxLang,
} from '../../syntax-check-languages.js'
import { parseSourceInProcess } from '../../syntax-check-engine.js'
import { hasErrorDiagnostic, type SyntaxDiagnostic } from '../../syntax-check-parse.js'
import { textResult } from '../_result.js'
import { resolveDesktopRoot, type DesktopRoot } from './root.js'

const CODEMAP_ACTIONS = ['structure', 'deps', 'importers', 'diff'] as const
const DEFAULT_EXCLUDE = 'node_modules,dist,.git,coverage,.turbo,.codemap'
const SYNTAX_MAX_FILES = 40

function mergeExclude(extra?: string): string {
  const parts = [
    ...DEFAULT_EXCLUDE.split(','),
    ...(extra ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  ]
  return [...new Set(parts)].join(',')
}

/**
 * The codemap invocation as one shell line.
 *
 * pwsh parses a quoted first token as a string EXPRESSION, so `'codemap' '--deps'`
 * is a ParserError. The call operator `&` is what turns the quoted name back into
 * a command, and only pwsh needs it — a POSIX shell runs `'codemap'` as written.
 * cmd.exe understands neither single quotes nor `&`-as-call, so quote in its terms.
 */
export function buildCodemapCommand(bin: string, argv: string[], target: ShellTarget): string {
  const quote =
    target.name === 'cmd'
      ? (value: string) => `"${value.replace(/"/g, '""')}"`
      : (value: string) => shellQuote(value, target.flavor)
  const program = target.flavor === 'pwsh' ? `& ${quote(bin)}` : quote(bin)
  return [program, ...argv.map(quote)].join(' ')
}

export function registerDesktopCodeTools(registry: ToolRegistry, root: DesktopRoot): void {
  registry.upsert(
    {
      name: 'code::map',
      description:
        'Map the current workspace with the local codemap CLI: directory tree, import/dependency flow, who-imports-a-file, or git diff vs a ref. Read-only. Prefer this over shell::exec for structure questions.',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: [...CODEMAP_ACTIONS],
            description:
              'structure = tree (default); deps = import/function flow; importers = who depends on file; diff = changed files vs ref',
          },
          path: {
            type: 'string',
            description:
              'Subdirectory or file to analyze (relative to workspace root). Default: root.',
          },
          file: {
            type: 'string',
            description: 'Required for importers: relative path of the file to check.',
          },
          depth: {
            type: 'number',
            description: 'Tree / reverse-dep depth. structure default 4; importers default 2.',
          },
          ref: { type: 'string', description: 'Git ref for diff (default main).' },
          exclude: {
            type: 'string',
            description: `Extra exclude patterns, comma-separated. Always includes ${DEFAULT_EXCLUDE}.`,
          },
          only: {
            type: 'string',
            description: 'Only these extensions, comma-separated, e.g. ts,tsx.',
          },
          json: { type: 'boolean', description: 'Ask CLI for JSON output when supported.' },
        },
      },
      usage:
        '查仓库结构/依赖/影响面时用 code::map，不要用 shell 跑 codemap。structure 看目录；deps 看 import 流；改某文件前 importers+file；大改前 diff。',
      source: 'builtin',
      scope: 'workspace',
      category: 'code',
    },
    async (args, ctx) => {
      const actionRaw = String(args.action ?? 'structure').trim() || 'structure'
      if (!(CODEMAP_ACTIONS as readonly string[]).includes(actionRaw)) {
        return textResult(`invalid action: ${actionRaw} (use ${CODEMAP_ACTIONS.join('|')})`, true)
      }
      if (actionRaw === 'importers' && !String(args.file ?? '').trim()) {
        return textResult('importers requires file (relative path of the source file)', true)
      }
      const workspaceRoot = resolveDesktopRoot(root, ctx.sessionId)
      const rawPath = String(args.path ?? '').trim()
      let target = workspaceRoot
      if (rawPath) {
        const resolved = resolvePathAgainstRoots(workspaceRoot, rawPath)
        if (!resolved.ok) return textResult(resolved.reason, true)
        target = resolved.path
      }

      const argv: string[] = []
      if (actionRaw === 'deps') argv.push('--deps')
      if (actionRaw === 'diff')
        argv.push('--diff', '--ref', String(args.ref ?? '').trim() || 'main')
      if (actionRaw === 'importers') argv.push('--importers', String(args.file ?? '').trim())
      const depth =
        typeof args.depth === 'number' && Number.isFinite(args.depth) ? args.depth : undefined
      if (depth != null && depth > 0) argv.push('--depth', String(Math.min(Math.floor(depth), 32)))
      else if (actionRaw === 'structure') argv.push('--depth', '4')
      else if (actionRaw === 'importers') argv.push('--depth', '2')
      argv.push('--exclude', mergeExclude(String(args.exclude ?? '').trim() || undefined))
      if (String(args.only ?? '').trim()) argv.push('--only', String(args.only).trim())
      if (args.json === true) argv.push('--json')
      argv.push(target)

      // Web resolves CODEMAP_BIN / ~/.local/bin / GOBIN explicitly; a bare
      // `codemap` on PATH misses Go/user installs under a desktop launcher.
      const bin = process.env.CODEMAP_BIN?.trim() || 'codemap'
      const goBin = process.env.GOBIN?.trim() || join(homedir(), 'go', 'bin')
      const pathPrefix = [
        join(homedir(), '.waw', 'bin'),
        join(homedir(), '.local', 'bin'),
        goBin,
      ].join(delimiter)
      const shell = resolveShellTarget()
      const result = await runShell({
        command: buildCodemapCommand(bin, argv, shell),
        env: { PATH: `${pathPrefix}${delimiter}${process.env.PATH ?? ''}` },
        shell,
        cwd: workspaceRoot,
        signal: ctx.signal,
        timeoutMs: 60_000,
        maxOutputBytes: 65_536,
      })
      if (result.timedOut) {
        return textResult('[timed out] codemap did not finish in 60s', true)
      }
      if ((result.exitCode ?? 1) !== 0) {
        const detail = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join('\n')
        return textResult(
          detail || 'codemap CLI not found. Install it or set CODEMAP_BIN on PATH.',
          true,
        )
      }
      const suffix = [result.timedOut ? '[timed out]' : '', result.truncated ? '[truncated]' : '']
        .filter(Boolean)
        .join(' ')
      return textResult([result.stdout.trim() || '(empty)', suffix].filter(Boolean).join('\n'))
    },
  )

  registry.upsert(
    {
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
        '改完代码后用 code::syntax 查语法。解析器内嵌在 TUI 中（tree-sitter），不依赖本机 rustc/tsc。path 给文件或目录；返回 JSON：ok + diagnostics（backend=parser）。',
      source: 'builtin',
      scope: 'workspace',
      category: 'code',
    },
    async (args, ctx) => {
      const rawPath = String(args.path ?? '').trim()
      if (!rawPath) return textResult('path required', true)
      const langRaw = String(args.language ?? '').trim()
      if (langRaw && !isSyntaxLang(langRaw)) {
        return textResult(`unsupported language: ${langRaw} (use ${SYNTAX_LANGS.join('|')})`, true)
      }
      const forcedLang = langRaw && isSyntaxLang(langRaw) ? (langRaw as SyntaxLang) : undefined
      const workspaceRoot = resolveDesktopRoot(root, ctx.sessionId)
      const resolved = resolvePathAgainstRoots(workspaceRoot, rawPath)
      if (!resolved.ok) return textResult(resolved.reason, true)

      const collected = await collectSourceFiles(resolved.path, forcedLang)
      if ('error' in collected && collected.error) {
        return textResult(collected.error, true)
      }
      if (collected.files.length === 0) {
        return textResult(
          JSON.stringify(
            {
              ok: false,
              filesChecked: 0,
              diagnostics: [],
              error: `no supported source files (${SYNTAX_LANGS.join('/')})`,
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
      for (const file of collected.files) {
        if (ctx.signal.aborted) break
        const detected = forcedLang ?? detectSyntaxLang(file)
        if (!detected) continue
        let text: string
        try {
          text = await readFile(file, 'utf8')
        } catch (err) {
          missingCheckers.push(`${file}: ${err instanceof Error ? err.message : String(err)}`)
          continue
        }
        const inProcess = await parseSourceInProcess({ lang: detected, file, text })
        if (inProcess === null) {
          missingCheckers.push(`${file}: in-process parser unavailable`)
          diagnostics.push({
            file,
            line: 1,
            column: 1,
            severity: 'error',
            message: 'in-process parser unavailable',
            source: detected,
            backend: 'parser',
          })
          continue
        }
        filesChecked.push(file)
        diagnostics.push(...inProcess)
      }

      const ok = !hasErrorDiagnostic(diagnostics) && missingCheckers.length === 0
      const payload = {
        ok,
        filesChecked: filesChecked.length,
        truncated: collected.truncated,
        missingCheckers: missingCheckers.length ? missingCheckers : undefined,
        diagnostics,
      }
      return textResult(JSON.stringify(payload, null, 2), !ok)
    },
  )
}

async function collectSourceFiles(
  target: string,
  lang?: SyntaxLang,
): Promise<{ files: string[]; truncated: boolean; error?: string }> {
  let st
  try {
    st = await stat(target)
  } catch (err) {
    return { files: [], truncated: false, error: err instanceof Error ? err.message : String(err) }
  }
  if (st.isFile()) {
    const detected = detectSyntaxLang(target)
    if (lang ? !fileMatchesLang(target, lang) : !detected) return { files: [], truncated: false }
    return { files: [target], truncated: false }
  }
  const files: string[] = []
  let truncated = false
  const walk = async (dir: string): Promise<void> => {
    if (files.length >= SYNTAX_MAX_FILES) {
      truncated = true
      return
    }
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (files.length >= SYNTAX_MAX_FILES) {
        truncated = true
        return
      }
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (
          SKIP_DIR_NAMES.has(entry.name) ||
          entry.name === 'coverage' ||
          entry.name.startsWith('.')
        )
          continue
        await walk(full)
      } else if (entry.isFile()) {
        const detected = detectSyntaxLang(full)
        if (!detected) continue
        if (lang && !fileMatchesLang(full, lang)) continue
        files.push(full)
      }
    }
  }
  await walk(target)
  return { files, truncated }
}
