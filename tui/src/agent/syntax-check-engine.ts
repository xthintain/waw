// 项目内语法引擎：tree-sitter WASM（GitHub tree-sitter 各语言 grammar）+ luaparse。
// 在 agent-service 进程内解析，不 spawn rustc/tsc/gcc。
import { createRequire } from 'node:module'
import { extname, join } from 'node:path'
import { Parser, Language, type Node } from 'web-tree-sitter'
import luaparse from 'luaparse'
import type { SyntaxLang } from './syntax-check-languages.js'
import type { SyntaxDiagnostic } from './syntax-check-parse.js'
import { fileURLToPath } from 'node:url'

const log = {
  warn: (meta: Record<string, unknown>, msg: string) => {
    // eslint-disable-next-line no-console -- TUI has no logger yet; stderr is the log
    console.warn(`[syntax-engine] ${msg}`, meta)
  },
}
// tui package root (this file lives at src/agent/… → ../../package.json).
const requireFromPkg = createRequire(
  join(fileURLToPath(new URL('../..', import.meta.url)), 'package.json'),
)

const WASM_BY_LANG: Record<Exclude<SyntaxLang, 'lua'>, string> = {
  rust: 'tree-sitter-rust.wasm',
  go: 'tree-sitter-go.wasm',
  python: 'tree-sitter-python.wasm',
  ts: 'tree-sitter-typescript.wasm',
  js: 'tree-sitter-javascript.wasm',
  java: 'tree-sitter-java.wasm',
  cpp: 'tree-sitter-cpp.wasm',
  c: 'tree-sitter-c.wasm',
  csharp: 'tree-sitter-c_sharp.wasm',
}

const MAX_ERRORS = 40

let initPromise: Promise<void> | null = null
const languageCache = new Map<string, Language>()

function resolveWasm(rel: string): string {
  return requireFromPkg.resolve(`@repomix/tree-sitter-wasms/out/${rel}`)
}

function resolveRuntimeWasm(): string {
  return requireFromPkg.resolve('web-tree-sitter/web-tree-sitter.wasm')
}

export function wasmFileFor(lang: SyntaxLang, filePath: string): string | null {
  if (lang === 'lua') return null
  const ext = extname(filePath).toLowerCase()
  if (ext === '.tsx') return 'tree-sitter-tsx.wasm'
  if (ext === '.jsx') return 'tree-sitter-javascript.wasm'
  return WASM_BY_LANG[lang]
}

async function ensureInit(): Promise<void> {
  if (!initPromise) {
    const runtime = resolveRuntimeWasm()
    initPromise = Parser.init({
      locateFile(scriptName: string) {
        return scriptName.endsWith('.wasm') ? runtime : scriptName
      },
    } as Parameters<typeof Parser.init>[0])
  }
  await initPromise
}

async function loadLanguage(wasmFile: string): Promise<Language> {
  const cached = languageCache.get(wasmFile)
  if (cached) return cached
  const path = resolveWasm(wasmFile)
  const lang = await Language.load(path)
  languageCache.set(wasmFile, lang)
  return lang
}

function collectErrorNodes(node: Node, file: string, out: SyntaxDiagnostic[]): void {
  if (out.length >= MAX_ERRORS) return
  if (node.type === 'ERROR' || node.isMissing) {
    const snippet = node.text.replace(/\s+/g, ' ').slice(0, 48)
    out.push({
      file,
      line: node.startPosition.row + 1,
      column: node.startPosition.column + 1,
      severity: 'error',
      message: node.isMissing
        ? `missing ${node.type}`
        : snippet
          ? `syntax error near ${JSON.stringify(snippet)}`
          : 'syntax error',
      source: 'tree-sitter',
      backend: 'parser',
    })
  }
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i)
    if (child) collectErrorNodes(child, file, out)
  }
}

function parseLua(file: string, text: string): SyntaxDiagnostic[] {
  try {
    luaparse.parse(text, { luaVersion: '5.3', locations: true, comments: false })
    return []
  } catch (err) {
    const e = err as { line?: number; column?: number; message?: string }
    return [
      {
        file,
        line: e.line ?? 1,
        column: (e.column ?? 0) + 1,
        severity: 'error',
        message: e.message ?? String(err),
        source: 'luaparse',
        backend: 'parser',
      },
    ]
  }
}

/** 进程内解析。成功（含 0 条诊断）返回数组；引擎不可用返回 null。 */
export async function parseSourceInProcess(opts: {
  lang: SyntaxLang
  file: string
  text: string
}): Promise<SyntaxDiagnostic[] | null> {
  if (opts.lang === 'lua') return parseLua(opts.file, opts.text)
  const wasmFile = wasmFileFor(opts.lang, opts.file)
  if (!wasmFile) return null
  try {
    await ensureInit()
    const language = await loadLanguage(wasmFile)
    const parser = new Parser()
    parser.setLanguage(language)
    const tree = parser.parse(opts.text)
    if (!tree) {
      parser.delete()
      return null
    }
    try {
      const out: SyntaxDiagnostic[] = []
      collectErrorNodes(tree.rootNode, opts.file, out)
      return out
    } finally {
      tree.delete()
      parser.delete()
    }
  } catch (err) {
    log.warn(
      { lang: opts.lang, err: err instanceof Error ? err.message : String(err) },
      'in-process parser failed',
    )
    return null
  }
}
