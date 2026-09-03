// 内置 hook 插件：SyntaxGuard（语法自动检查）+ LineCountGuard（行数守卫）。
// hook 是「工具执行后的回调」：当 agent 通过编辑/创建代码文件的工具写盘后触发，
// 结果以固定格式追加到该工具返回文本之后，便于模型/日志清晰验证 hook 是否正确执行。
// 本模块不注册任何工具——仅作为 kind=hook 的内置插件条目展示于插件 Hub。
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, isAbsolute } from 'node:path'
import type { CallToolResult } from '@waw/shared-types'
import type { ToolContext } from '../tools/tool-registry'
import { resolvePathAgainstRoots } from '../workspaces/resolve-execution-roots'
import { detectSyntaxLang, type SyntaxLang } from '../tools/syntax-check-languages'
import { parseSourceInProcess } from '../tools/syntax-check-engine'
import { hasErrorDiagnostic } from '../tools/syntax-check-parse'
import { layerLogger } from '../../shared/logger'

const log = layerLogger('code-guard-hooks', 'tool', 'basic')

/** 内置 hook 插件固定 id（叶子常量，供 plugin-hub 引用避免环依赖） */
export const HOOK_SYNTAX_GUARD_ID = 'hook:syntax-guard'
export const HOOK_LINE_COUNT_GUARD_ID = 'hook:line-count-guard'

/** hook 追加块的分隔格式：=== hook:<pluginId> === ... === end hook:<pluginId> === */
export function hookBlock(pluginId: string, body: string): string {
  return `\n=== hook:${pluginId} ===\n${body}\n=== end hook:${pluginId} ===`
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
 * 引号感知：直接在原命令上匹配 > / >> 后的目标，优先捕获引号包裹的完整块
 * （文件名可含空格，如 'my file.go'），再回退到普通 token；取「最后一个重定向」的目标，
 * 规避引号内 echo 'a > b' 这类干扰。
 */
export function extractShellWriteTarget(cmd: string): string | null {
  if (!/[>]{1,2}/.test(cmd)) return null
  const re = /[>]{1,2}\s*(?:(['"])(.*?)\1|([^\s|;&]+))/g
  let target: string | null = null
  let mm: RegExpExecArray | null
  while ((mm = re.exec(cmd)) !== null) {
    const t = mm[2] ?? mm[3]
    if (t) target = t
  }
  if (!target) return null
  // 目标含变量/命令替换时无法确定实际路径，放弃（避免对未知路径做错误检查）
  if (target.includes('$(') || target.startsWith('$') || target.includes('`')) return null
  return target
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
  // 2) apply_patch：从 patch 文本第一个文件头提取
  if (toolName === 'cmd::apply_patch' || toolName === 'fs::apply_patch') {
    const patch = String(args.patch ?? args.diff ?? '')
    const m = patch.match(/^\+\+\+\s+([^\s\t]+)/m)
    if (m && m[1]) {
      const raw = stripShellQuotes(m[1])
      // 去掉统一 diff 的 b/ 前缀，得到相对工作区根的路径
      return raw.startsWith('b/') ? raw.slice(2) : raw
    }
    const m2 = patch.match(/^diff\s+--git\s+a\/[^\s]+\s+b\/([^\s]+)/m)
    if (m2 && m2[1]) return stripShellQuotes(m2[1])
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
  if (isAbsolute(raw)) {
    return roots.some((r) => raw.startsWith(r.endsWith('/') ? r : `${r}/`)) ? raw : null
  }
  const resolved = resolvePathAgainstRoots(roots, root, raw)
  return resolved.ok ? resolved.path : null
}

async function runSyntaxGuard(file: string): Promise<string> {
  const ext = extname(file).toLowerCase()
  const langRaw = detectSyntaxLang(file)
  if (!langRaw) return `syntax-guard: 跳过（不支持的代码类型：${ext || 'unknown'}）`
  const lang: SyntaxLang = langRaw as SyntaxLang
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (err) {
    return `syntax-guard: 无法读取 ${file}（${err instanceof Error ? err.message : String(err)}）`
  }
  const diags = await parseSourceInProcess({ lang, file, text })
  if (diags === null) {
    return `syntax-guard: 进程内解析器不可用，跳过（${file}）`
  }
  if (diags.length === 0) {
    return `syntax-guard: 通过 ✓（${file} 无语法错误）`
  }
  const hasError = hasErrorDiagnostic(diags)
  const preview = diags
    .slice(0, 5)
    .map((d) => `  - ${d.file}:${d.line}:${d.column} [${d.severity}] ${d.message}`)
    .join('\n')
  const tail = diags.length > 5 ? `\n  - …（共 ${diags.length} 条）` : ''
  return (
    `syntax-guard: ${hasError ? '发现语法错误' : '发现警告'}（${file}）\n${preview}${tail}\n` +
    (hasError ? `请修复语法错误后继续。` : `请留意上述警告。`)
  )
}

async function runLineCountGuard(file: string): Promise<string> {
  if (!isCodeFilePath(file)) return `line-count-guard: 跳过（非代码文件：${file}）`
  const lines = countCodeLines(file)
  if (lines === null) return `line-count-guard: 无法统计行数（${file}）`
  if (lines <= 1000) {
    return `line-count-guard: 通过 ✓（${file} 共 ${lines} 行，≤1000）`
  }
  return `line-count-guard: 超限（${file} 共 ${lines} 行，>1000）\n请拆分该文件，保持单文件 ≤1000 行。`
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
  }) => Promise<string>
}

/** 内置两个代码守卫 hook（导出便于测试与注册）。 */
export const CODE_GUARD_HOOKS: PostToolHook[] = [
  {
    pluginId: HOOK_SYNTAX_GUARD_ID,
    shouldRun: ({ toolName, args }) => isCodeEditCall(toolName, args),
    run: async ({ toolName, args, ctx, root, roots }) => {
      const file = resolveTargetFile(toolName, args, ctx, root, roots)
      if (!file) return 'syntax-guard: 无法定位被编辑的文件，跳过'
      return runSyntaxGuard(file)
    },
  },
  {
    pluginId: HOOK_LINE_COUNT_GUARD_ID,
    shouldRun: ({ toolName, args }) => isCodeEditCall(toolName, args),
    run: async ({ toolName, args, ctx, root, roots }) => {
      const file = resolveTargetFile(toolName, args, ctx, root, roots)
      if (!file) return 'line-count-guard: 无法定位被编辑的文件，跳过'
      return runLineCountGuard(file)
    },
  },
]

/** 工具执行成功后，按顺序运行所有已注册的代码守卫 hook，返回追加块文本（无触发则空串）。 */
export async function runCodeGuardHooks(
  toolName: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
  hooks: PostToolHook[] = CODE_GUARD_HOOKS,
): Promise<string> {
  const root = ctx.sandboxRoot ?? ctx.writableRoots?.[0] ?? ctx.remoteWorkspaceRoot ?? ''
  const roots =
    ctx.writableRoots && ctx.writableRoots.length > 0 ? ctx.writableRoots : root ? [root] : []
  if (!root) return ''
  const parts: string[] = []
  for (const hook of hooks) {
    try {
      if (!hook.shouldRun({ toolName, args, ctx, root, roots })) continue
      const body = await hook.run({ toolName, args, ctx, root, roots })
      if (body) parts.push(hookBlock(hook.pluginId, body))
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
    }
  }
  return parts.join('\n')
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
