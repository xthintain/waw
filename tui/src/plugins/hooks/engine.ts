// 内置 hook 插件：SyntaxGuard（语法自动检查）+ LineCountGuard（行数守卫）。
// 编辑/创建代码文件后始终产出 UI 报告（result.hooks）；仅语法错误或行数超限时
// 才按 === hook:<pluginId> === 块追加进工具返回文本，注入模型上下文。
// 本模块不注册任何工具——仅作为 kind=hook 的内置插件条目展示于插件 Hub。
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { extname, isAbsolute, resolve } from 'node:path'
import type { CallToolResult, ToolContext, ToolHookReport } from '../../agent/types.js'
import { resolvePathAgainstRoots } from '../../agent/tools/resolve-path.js'
import { detectSyntaxLang, type SyntaxLang } from '../../agent/syntax-check-languages.js'
import { parseSourceInProcess } from '../../agent/syntax-check-engine.js'
import { hasErrorDiagnostic } from '../../agent/syntax-check-parse.js'

const log = {
  warn: (meta: Record<string, unknown>, msg: string) => {
    // eslint-disable-next-line no-console -- TUI has no logger yet; stderr is the log
    console.warn(`[code-guard-hooks] ${msg}`, meta)
  },
}

/** 内置 hook 插件固定 id（叶子常量，供 plugin-hub 引用避免环依赖） */
export const HOOK_SYNTAX_GUARD_ID = 'hook:syntax-guard'
export const HOOK_LINE_COUNT_GUARD_ID = 'hook:line-count-guard'

export const HOOK_DISPLAY_NAMES: Record<string, string> = {
  [HOOK_SYNTAX_GUARD_ID]: 'SyntaxGuard',
  [HOOK_LINE_COUNT_GUARD_ID]: 'LineCountGuard',
}

export interface HookRunOutcome {
  status: ToolHookReport['status']
  inject: boolean
  summary: string
  body: string
}

/**
 * hook 追加块的分隔格式：=== hook:<id> === ... === end hook:<id> ===。
 * 内置插件 id 本身已带 `hook:` 前缀（`hook:syntax-guard`），此处统一去掉再补，
 * 否则模型看到的是 `hook:hook:syntax-guard`。
 */
export function hookBlock(pluginId: string, body: string): string {
  const id = pluginId.replace(/^hook:/, '')
  return `\n=== hook:${id} ===\n${body}\n=== end hook:${id} ===`
}

/** 编辑类工具：本身就是编辑代码文件（apply_patch 等结构化编辑），无条件触发。 */
const EDIT_TOOLS = new Set(['cmd::apply_patch', 'fs::apply_patch', 'edit', 'multi_edit'])

/** 单文件写入型工具：通过 path 参数定位目标文件，按扩展名判断是否代码文件。 */
const PATH_ARG_TOOLS = new Set(['fs::write_file', 'write', 'create_file', 'fs::create_file'])

/** 代码文件扩展名白名单（与 syntax-check 支持的语言对齐，额外覆盖 tsx/jsx/mjs/cjs/头文件）。 */
const CODE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.c',
  '.h',
  '.cpp',
  '.cc',
  '.cxx',
  '.hpp',
  '.cs',
  '.lua',
])

export function isCodeFilePath(p: string): boolean {
  const ext = extname(p).toLowerCase()
  if (!ext) return false
  return CODE_EXTENSIONS.has(ext)
}

function stripShellQuotes(s: string): string {
  const t = s.trim()
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1)
  }
  return t
}

/**
 * 从 shell 命令中提取「重定向写入」的目标文件路径（相对或绝对），提取不出返回 null。
 *
 * 按字符扫描而不是在整条命令上跑正则：`>` 只有在**引号外**、且不是 `>&` 描述符复制
 * 时才算重定向；遇到 heredoc 运算符（`<<` / `<<-`）就停止——它之后是脚本文本，
 * 里面的 `[ $x > 0 ]`、`printf '> %s'` 都不是写盘。旧实现取「最后一个 `>`」，
 * 于是 heredoc 正文里的比较符被当成文件名，改动清单里冒出 `0`、`ll',` 这类行。
 * 引号包裹的目标（可含空格）取引号内文本。
 */
export function extractShellWriteTarget(cmd: string): string | null {
  const all = scanShellWriteTargets(cmd)
  return all.length > 0 ? all[all.length - 1]!.target : null
}

interface ShellWriteTarget {
  target: string
  /** Offset of the target in the command; the `cd` prefix ends before it. */
  index: number
}

/**
 * Every redirect target in a command, with the position that decides its base
 * directory. Heredoc BODIES are skipped, not treated as the end of the command:
 * `cat > a <<EOF … EOF; cat > b <<EOF … EOF` writes two files, and the old
 * scanner stopped at the first `<<` and saw only the first.
 */
function scanShellWriteTargets(cmd: string): ShellWriteTarget[] {
  if (!cmd.includes('>')) return []
  const found: ShellWriteTarget[] = []
  let quote: "'" | '"' | '`' | null = null
  for (let i = 0; i < cmd.length; i += 1) {
    const ch = cmd[i]!
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '<' && cmd[i + 1] === '<') {
      const bodyStart = cmd.indexOf('\n', i)
      const delimiter = heredocDelimiter(cmd, i)
      if (!delimiter || bodyStart < 0) break
      const end = heredocEnd(cmd, bodyStart + 1, delimiter)
      if (end < 0) break
      i = end
      continue
    }
    if (ch !== '>') continue
    let j = i + 1
    while (cmd[j] === '>') j += 1
    if (cmd[j] === '&') {
      // `2>&1` / `>&-`: a descriptor, not a file.
      i = j
      continue
    }
    if (cmd[j] === '|') j += 1
    while (j < cmd.length && /\s/.test(cmd[j]!)) j += 1
    const open = cmd[j]
    if (open === "'" || open === '"') {
      const close = cmd.indexOf(open, j + 1)
      const t = close > j ? cmd.slice(j + 1, close) : ''
      // 目标含变量/命令替换时无法确定实际路径，放弃
      if (t && !t.includes('$(') && !t.startsWith('$') && !t.includes('`')) {
        found.push({ target: t, index: j })
      }
      i = close > j ? close : cmd.length
      continue
    }
    let end = j
    while (end < cmd.length && !/[\s|;&<>()]/.test(cmd[end]!)) end += 1
    const t = cmd.slice(j, end)
    if (t && !t.includes('$(') && !t.startsWith('$') && !t.includes('`')) {
      found.push({ target: t, index: j })
    }
    i = end - 1
  }
  return found
}

/** Heredoc delimiter after `<<` / `<<-`, with quotes stripped. */
function heredocDelimiter(cmd: string, at: number): string | null {
  let j = at + 2
  if (cmd[j] === '-') j += 1
  while (j < cmd.length && (cmd[j] === ' ' || cmd[j] === '\t')) j += 1
  const open = cmd[j]
  if (open === "'" || open === '"') {
    const close = cmd.indexOf(open, j + 1)
    return close > j ? cmd.slice(j + 1, close) : null
  }
  let end = j
  while (end < cmd.length && !/[\s;&|<>()]/.test(cmd[end]!)) end += 1
  return end > j ? cmd.slice(j, end) : null
}

/** Index of the `\n` ending the delimiter line, or -1 when it never comes. */
function heredocEnd(cmd: string, from: number, delimiter: string): number {
  let start = from
  while (start <= cmd.length) {
    let end = cmd.indexOf('\n', start)
    if (end < 0) end = cmd.length
    if (cmd.slice(start, end).trim() === delimiter) return end
    if (end === cmd.length) break
    start = end + 1
  }
  return -1
}

/** A statically known `cd` argument, or null when the shell would expand it. */
function literalDir(raw: string): string | null {
  const dir = stripShellQuotes(raw)
  if (!dir || dir === '-' || dir.includes('$') || dir.includes('`')) return null
  if (dir === '~') return homedir()
  if (dir.startsWith('~/')) return resolve(homedir(), dir.slice(2))
  return dir
}

/**
 * The directory a command is in when it performs a redirect.
 *
 * Models write files after changing directory all the time:
 *   mkdir -p logo-preview/animals && cd logo-preview/animals && cat > a.svg <<EOF
 * The target is then relative to THAT directory. Resolving it against the
 * workspace root measured a path that never existed — both sides counted 0 and
 * the edit tally claimed "+0 -0" for work that clearly happened.
 */
function shellBaseBefore(cmd: string, at: number, root: string): string {
  let base = root
  const re = /(?:^|[&;|\n(])\s*(?:cd|pushd)\s+(?:--\s+)?("[^"]*"|'[^']*'|[^\s;&|]+)/g
  for (const match of cmd.slice(0, at).matchAll(re)) {
    const dir = literalDir(match[1] ?? '')
    if (dir == null) return base
    base = resolve(base, dir)
  }
  return base
}

/**
 * Redirect targets that are not file edits.
 *
 * `… > /dev/null` silences output; it does not write a file, and counting it put
 * a "变更 1 个文件 /dev/null +0 -0" card under read-only commands. The same goes
 * for the other character devices, kernel pseudo-files, and Windows' reserved
 * device names. `/dev/shm/...` is deliberately allowed — those are real files on
 * a tmpfs.
 */
const NON_FILE_TARGET =
  /^(?:\/dev\/(?:null|zero|full|random|urandom|stdin|stdout|stderr|tty|console|fd(?:\/.*)?|pts\/.*)|\/proc\/.*|\/sys\/.*)$/i

function isNonFileTarget(target: string): boolean {
  const path = target.replace(/\\/g, '/')
  if (NON_FILE_TARGET.test(path)) return true
  // `NUL`, `nul.txt`, `CON`, `COM1` — reserved on Windows, bare or as the basename.
  const base = path.slice(path.lastIndexOf('/') + 1)
  return /^(?:nul|con|prn|aux|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(base)
}

/**
 * Absolute paths a shell command's redirects write, each resolved against the
 * directory the command `cd`s into before it. Absolute targets pass through.
 *
 * Only real file targets come back: descriptors (`2>&1`), discard devices and
 * kernel pseudo-files are not edits.
 */
export function extractShellWriteFiles(cmd: string, root: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const { target, index } of scanShellWriteTargets(cmd)) {
    const file = stripShellQuotes(target)
    if (!file || isNonFileTarget(file)) continue
    const abs = isAbsolute(file) ? file : resolve(shellBaseBefore(cmd, index, root), file)
    if (seen.has(abs)) continue
    seen.add(abs)
    out.push(abs)
  }
  return out
}

/** 从工具调用中解析出被写盘的目标文件路径（相对或绝对），解析不出返回 null。 */
export function extractWrittenPath(
  toolName: string,
  args: Record<string, unknown>,
  root: string,
): string | null {
  void root
  // 1) 带 path 参数的单文件写入工具
  if (PATH_ARG_TOOLS.has(toolName)) {
    const p = String(args.path ?? '').trim()
    if (p) return stripShellQuotes(p)
  }
  // 2) apply_patch：优先解析真正的操作头（Codex *** Add/Update/Delete File）
  // 与 diff --git，最后才回退到 unified diff 的 +++ 行。新增内容行也可能以
  // `+++ ` 开头，先匹配内容行会被伪造路径带出工作区。
  if (toolName === 'cmd::apply_patch' || toolName === 'fs::apply_patch') {
    const patch = String(args.patch ?? args.diff ?? '')
    const m3 = patch.match(/^\*\*\*\s+(?:Add|Update|Delete) File:\s+(.+)$/m)
    if (m3 && m3[1]) return stripShellQuotes(m3[1].trim())
    const m2 = patch.match(/^diff\s+--git\s+a\/[^\s]+\s+b\/([^\s]+)/m)
    if (m2 && m2[1]) return stripShellQuotes(m2[1])
    const paired = patch.match(/^---\s+[^\n]+\n\+\+\+\s+([^\s\t]+)/m)
    if (paired && paired[1]) {
      const raw = stripShellQuotes(paired[1])
      // 去掉统一 diff 的 b/ 前缀，得到相对工作区根的路径
      return raw.startsWith('b/') ? raw.slice(2) : raw
    }
    const m = patch.match(/^\+\+\+\s+([^\s\t]+)/m)
    if (m && m[1]) {
      const raw = stripShellQuotes(m[1])
      // 去掉统一 diff 的 b/ 前缀，得到相对工作区根的路径
      return raw.startsWith('b/') ? raw.slice(2) : raw
    }
    return null
  }
  // 3) shell::exec：命令文本中重定向写入的目标文件
  if (toolName === 'shell::exec' || toolName === 'shell::run_command') {
    const cmd = String(args.command ?? args.cmd ?? '')
    const target = extractShellWriteTarget(cmd)
    return target ? stripShellQuotes(target) : null
  }
  return null
}

/**
 * 本次工具调用是否为「编辑/创建代码文件」：
 * - 编辑类工具（apply_patch/edit）无条件命中；
 * - fs::write_file 等按 path 扩展名判断；
 * - shell 需提取出重定向目标且扩展名是代码文件。
 */
export function isCodeEditCall(toolName: string, args: Record<string, unknown>): boolean {
  if (EDIT_TOOLS.has(toolName)) return true
  if (PATH_ARG_TOOLS.has(toolName)) {
    const p = String(args.path ?? '').trim()
    return p ? isCodeFilePath(p) : false
  }
  if (toolName === 'shell::exec' || toolName === 'shell::run_command') {
    const cmd = String(args.command ?? args.cmd ?? '')
    const target = extractShellWriteTarget(cmd)
    if (!target) return false
    return isCodeFilePath(stripShellQuotes(target))
  }
  return false
}

/** 计算目标文件的行数（读取失败返回 null）。 */
export function countCodeLines(file: string): number | null {
  if (!existsSync(file)) return null
  try {
    const st = statSync(file)
    if (!st.isFile()) return null
    const text = readFileSync(file, 'utf8')
    if (text.length === 0) return 0
    return text.split(/\r?\n/).length
  } catch {
    return null
  }
}

function resolveTargetFile(
  toolName: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
  root: string,
  roots: string[],
): string | null {
  void ctx
  const raw = extractWrittenPath(toolName, args, root)
  if (!raw) return null
  // Both relative and absolute spellings go through the same fence: it
  // normalizes `..`/`.` and resolves symlinks, so `<root>/../secret.ts` and
  // `<root>-evil/x.ts` no longer pass a raw string prefix check.
  for (const candidateRoot of roots.length > 0 ? roots : [root]) {
    const resolved = resolvePathAgainstRoots(candidateRoot, raw)
    if (resolved.ok) return resolved.path
  }
  return null
}

function skipOutcome(prefix: string, summary: string): HookRunOutcome {
  return { status: 'skip', inject: false, summary, body: `${prefix}: ${summary}` }
}

async function runSyntaxGuard(file: string): Promise<HookRunOutcome> {
  const ext = extname(file).toLowerCase()
  const langRaw = detectSyntaxLang(file)
  if (!langRaw) {
    return skipOutcome('syntax-guard', `跳过（不支持的代码类型：${ext || 'unknown'}）`)
  }
  const lang: SyntaxLang = langRaw as SyntaxLang
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (err) {
    return skipOutcome(
      'syntax-guard',
      `无法读取 ${file}（${err instanceof Error ? err.message : String(err)}）`,
    )
  }
  const diags = await parseSourceInProcess({ lang, file, text })
  if (diags === null) {
    return skipOutcome('syntax-guard', `进程内解析器不可用，跳过（${file}）`)
  }
  if (diags.length === 0) {
    const body = `syntax-guard: 通过 ✓（${file} 无语法错误）`
    return { status: 'pass', inject: false, summary: `通过 · 无语法错误`, body }
  }
  const hasError = hasErrorDiagnostic(diags)
  const preview = diags
    .slice(0, 5)
    .map((d) => `  - ${d.file}:${d.line}:${d.column} [${d.severity}] ${d.message}`)
    .join('\n')
  const tail = diags.length > 5 ? `\n  - …（共 ${diags.length} 条）` : ''
  const body =
    `syntax-guard: ${hasError ? '发现语法错误' : '发现警告'}（${file}）\n${preview}${tail}\n` +
    (hasError ? `请修复语法错误后继续。` : `请留意上述警告。`)
  if (hasError) {
    return { status: 'fail', inject: true, summary: `语法错误 · ${diags.length} 条`, body }
  }
  return { status: 'pass', inject: false, summary: `警告 · ${diags.length} 条（未注入）`, body }
}

async function runLineCountGuard(file: string): Promise<HookRunOutcome> {
  if (!isCodeFilePath(file)) {
    return skipOutcome('line-count-guard', `跳过（非代码文件：${file}）`)
  }
  const lines = countCodeLines(file)
  if (lines === null) {
    return skipOutcome('line-count-guard', `无法统计行数（${file}）`)
  }
  if (lines <= 1000) {
    const body = `line-count-guard: 通过 ✓（${file} 共 ${lines} 行，≤1000）`
    return { status: 'pass', inject: false, summary: `通过 · ${lines} 行`, body }
  }
  const body = `line-count-guard: 超限（${file} 共 ${lines} 行，>1000）\n请拆分该文件，保持单文件 ≤1000 行。`
  return { status: 'fail', inject: true, summary: `超限 · ${lines} 行`, body }
}

export interface PostToolHook {
  pluginId: string
  /** 是否对该工具调用触发（编辑/创建代码文件判定） */
  shouldRun: (opts: {
    toolName: string
    args: Record<string, unknown>
    ctx: ToolContext
    root: string
    roots: string[]
  }) => boolean
  run: (opts: {
    toolName: string
    args: Record<string, unknown>
    ctx: ToolContext
    root: string
    roots: string[]
  }) => Promise<HookRunOutcome>
}

/** 内置两个代码守卫 hook（导出便于测试与注册）。 */
export const CODE_GUARD_HOOKS: PostToolHook[] = [
  {
    pluginId: HOOK_SYNTAX_GUARD_ID,
    shouldRun: ({ toolName, args }) => isCodeEditCall(toolName, args),
    run: async ({ toolName, args, ctx, root, roots }) => {
      const file = resolveTargetFile(toolName, args, ctx, root, roots)
      if (!file) return skipOutcome('syntax-guard', '无法定位被编辑的文件，跳过')
      return runSyntaxGuard(file)
    },
  },
  {
    pluginId: HOOK_LINE_COUNT_GUARD_ID,
    shouldRun: ({ toolName, args }) => isCodeEditCall(toolName, args),
    run: async ({ toolName, args, ctx, root, roots }) => {
      const file = resolveTargetFile(toolName, args, ctx, root, roots)
      if (!file) return skipOutcome('line-count-guard', '无法定位被编辑的文件，跳过')
      return runLineCountGuard(file)
    },
  },
]

function toReport(pluginId: string, outcome: HookRunOutcome): ToolHookReport {
  return {
    pluginId,
    name: HOOK_DISPLAY_NAMES[pluginId] ?? pluginId,
    status: outcome.status,
    inject: outcome.inject,
    summary: outcome.summary,
    detail: outcome.body,
  }
}

/** 工具执行成功后运行代码守卫。始终产出 UI 报告；仅 inject=true 才写入模型上下文。 */
export async function runCodeGuardHooks(
  toolName: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
  hooks: PostToolHook[] = CODE_GUARD_HOOKS,
): Promise<ToolHookReport[]> {
  const root = ctx.workspaceRoot ?? ''
  const roots = root ? [root] : []
  if (!root) return []
  const reports: ToolHookReport[] = []
  for (const hook of hooks) {
    try {
      if (!hook.shouldRun({ toolName, args, ctx, root, roots })) continue
      const outcome = await hook.run({ toolName, args, ctx, root, roots })
      reports.push(toReport(hook.pluginId, outcome))
    } catch (err) {
      log.warn(
        {
          requestId: ctx.requestId,
          pluginId: hook.pluginId,
          err: err instanceof Error ? err.message : String(err),
          event: 'hook.run.failed',
        },
        'post-run hook failed',
      )
      reports.push(toReport(hook.pluginId, skipOutcome(hook.pluginId, '执行失败，已跳过')))
    }
  }
  return reports
}

/** 把需注入的 hook 块写入 content，并把全部报告挂到 result.hooks 供前端展示。 */
export function applyHookReports(
  result: CallToolResult,
  reports: ToolHookReport[],
): CallToolResult {
  if (reports.length === 0) return result
  const injectText = reports
    .filter((r) => r.inject && r.detail)
    .map((r) => hookBlock(r.pluginId, r.detail ?? ''))
    .join('\n')
  const withText = injectText ? appendHookResult(result, injectText) : result
  return { ...withText, hooks: reports }
}

/** 把追加块合并进工具返回结果：优先追加到文本块，保留 isError 语义不变。 */
export function appendHookResult(result: CallToolResult, appendText: string): CallToolResult {
  if (!appendText) return result
  const content = result.content.map((c) => {
    if (c.type === 'text') {
      return { ...c, text: `${c.text}\n${appendText}` }
    }
    return c
  })
  const hasText = content.some((c) => c.type === 'text')
  if (!hasText) {
    content.push({ type: 'text', text: appendText })
  }
  return { ...result, content }
}
