// 把各编译器/解析器输出收成 LSP Diagnostic 形（file/line/col/severity/message/source）。
// 行号列号与 gcc/rustc/tsc 一致，从 1 起。

export type DiagnosticSeverity = 'error' | 'warning' | 'note'

export interface SyntaxDiagnostic {
  file: string
  line: number
  column: number
  severity: DiagnosticSeverity
  message: string
  source: string
  code?: string
  /** parser = 项目内 tree-sitter/luaparse；lsp = 语言服务器；compiler = 本机编译器兜底 */
  backend?: 'parser' | 'lsp' | 'compiler'
}

function severityOf(raw: string): DiagnosticSeverity {
  const s = raw.toLowerCase()
  if (s.includes('warn')) return 'warning'
  if (s.includes('note') || s.includes('info') || s.includes('help')) return 'note'
  return 'error'
}

export function parseColonDiagnostics(text: string, source: string): SyntaxDiagnostic[] {
  const out: SyntaxDiagnostic[] = []
  const re = /^(.+?):(\d+)(?::(\d+))?:\s*(error|warning|note|fatal error|info)?\s*:?\s*(.+)$/i
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(re)
    if (!m) continue
    const msg = (m[5] ?? '').trim()
    if (!msg) continue
    if (/^\s*(note|help)\b/i.test(msg) && !m[4]) continue
    out.push({
      file: m[1]!,
      line: Number(m[2]),
      column: m[3] ? Number(m[3]) : 1,
      severity: severityOf(m[4] || 'error'),
      message: msg,
      source,
    })
  }
  return out
}

/** rustc --error-format=json：每行一个对象（与 rust-analyzer 同源诊断）。 */
export function parseRustcJson(text: string): SyntaxDiagnostic[] {
  const out: SyntaxDiagnostic[] = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) continue
    let obj: {
      message?: string
      level?: string
      code?: { code?: string } | string | null
      spans?: Array<{
        file_name?: string
        line_start?: number
        column_start?: number
        is_primary?: boolean
      }>
    }
    try {
      obj = JSON.parse(trimmed) as typeof obj
    } catch {
      continue
    }
    if (!obj.message || !obj.level) continue
    if (obj.level === 'failure-note') continue
    const span = obj.spans?.find((s) => s.is_primary) ?? obj.spans?.[0]
    const code = typeof obj.code === 'string' ? obj.code : obj.code?.code
    out.push({
      file: span?.file_name ?? '',
      line: span?.line_start ?? 1,
      column: span?.column_start ?? 1,
      severity: severityOf(obj.level),
      message: obj.message,
      source: 'rustc',
      code,
    })
  }
  return out
}

/** gcc -fdiagnostics-format=json 数组。 */
export function parseGccJson(text: string): SyntaxDiagnostic[] {
  const start = text.indexOf('[')
  if (start < 0) return []
  let arr: Array<{
    kind?: string
    message?: string
    option?: string
    locations?: Array<{ caret?: { file?: string; line?: number; column?: number } }>
  }>
  try {
    arr = JSON.parse(text.slice(start)) as typeof arr
  } catch {
    return []
  }
  if (!Array.isArray(arr)) return []
  const out: SyntaxDiagnostic[] = []
  for (const d of arr) {
    if (!d?.message) continue
    const caret = d.locations?.[0]?.caret
    out.push({
      file: caret?.file ?? '',
      line: caret?.line ?? 1,
      column: caret?.column ?? 1,
      severity: severityOf(d.kind ?? 'error'),
      message: d.message,
      source: 'gcc',
      code: d.option,
    })
  }
  return out
}

/** tsc / csc：file(line,col): error TS1234: msg */
export function parseParenDiagnostics(text: string, source: string): SyntaxDiagnostic[] {
  const out: SyntaxDiagnostic[] = []
  const re = /^(.+)\((\d+),(\d+)\):\s*(error|warning|fatal error)\s+(?:([A-Z]+\d+):\s*)?(.+)$/i
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(re)
    if (!m) continue
    out.push({
      file: m[1]!,
      line: Number(m[2]),
      column: Number(m[3]),
      severity: severityOf(m[4]!),
      message: (m[6] ?? '').trim(),
      source,
      code: m[5] || undefined,
    })
  }
  return out
}

export function parsePythonPyCompile(text: string, file: string): SyntaxDiagnostic[] {
  const fileLine = text.match(/File "([^"]+)", line (\d+)/)
  const err = text.match(/^\s*(SyntaxError|IndentationError|TabError):\s*(.+)$/m)
  if (!err) return parseColonDiagnostics(text, 'py_compile')
  return [
    {
      file: fileLine?.[1] ?? file,
      line: fileLine ? Number(fileLine[2]) : 1,
      column: 1,
      severity: 'error',
      message: `${err[1]}: ${err[2]}`,
      source: 'py_compile',
    },
  ]
}

export function parseNodeCheck(text: string, file: string): SyntaxDiagnostic[] {
  const loc = text.match(/^(.+):(\d+)(?::(\d+))?/m)
  const err = text.match(/^(SyntaxError|TypeError|ReferenceError):\s*(.+)$/m)
  if (!err && !loc) return parseColonDiagnostics(text, 'node')
  if (!err) return parseColonDiagnostics(text, 'node')
  return [
    {
      file: loc?.[1] ?? file,
      line: loc ? Number(loc[2]) : 1,
      column: loc?.[3] ? Number(loc[3]) : 1,
      severity: 'error',
      message: `${err[1]}: ${err[2]}`,
      source: 'node',
    },
  ]
}

export function parseLuac(text: string, file: string): SyntaxDiagnostic[] {
  const m = text.match(/(?:luac|luajit):\s*(.+?):(\d+):\s*(.+)/i)
  if (!m) return parseColonDiagnostics(text, 'luac')
  return [
    {
      file: m[1] || file,
      line: Number(m[2]),
      column: 1,
      severity: 'error',
      message: m[3]!.trim(),
      source: 'luac',
    },
  ]
}

export function parseJavac(text: string): SyntaxDiagnostic[] {
  const out: SyntaxDiagnostic[] = []
  const re = /^(.+):(\d+):\s*(error|warning):\s*(.+)$/i
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(re)
    if (!m) continue
    out.push({
      file: m[1]!,
      line: Number(m[2]),
      column: 1,
      severity: severityOf(m[3]!),
      message: m[4]!.trim(),
      source: 'javac',
    })
  }
  return out
}

export function parseCheckerOutput(opts: {
  lang: 'rust' | 'go' | 'python' | 'ts' | 'js' | 'java' | 'cpp' | 'c' | 'csharp' | 'lua'
  source: string
  file: string
  stdout: string
  stderr: string
}): SyntaxDiagnostic[] {
  const combined = [opts.stderr, opts.stdout].filter(Boolean).join('\n')
  switch (opts.lang) {
    case 'rust': {
      const json = parseRustcJson(combined)
      return json.length ? json : parseColonDiagnostics(combined, 'rustc')
    }
    case 'cpp':
    case 'c': {
      const json = parseGccJson(combined)
      return json.length ? json : parseColonDiagnostics(combined, opts.source)
    }
    case 'ts':
    case 'csharp':
      return parseParenDiagnostics(combined, opts.source)
    case 'python':
      return parsePythonPyCompile(opts.stderr || opts.stdout, opts.file)
    case 'js':
      return parseNodeCheck(opts.stderr || opts.stdout, opts.file)
    case 'lua':
      return parseLuac(opts.stderr || opts.stdout, opts.file)
    case 'java':
      return parseJavac(combined)
    case 'go':
      // gofmt 成功时 stdout 是格式化源码，诊断只在 stderr
      return parseColonDiagnostics(opts.stderr, 'gofmt')
    default:
      return parseColonDiagnostics(combined, opts.source)
  }
}

export function hasErrorDiagnostic(diags: SyntaxDiagnostic[]): boolean {
  return diags.some((d) => d.severity === 'error')
}
