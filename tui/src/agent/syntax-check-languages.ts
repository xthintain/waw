// code::syntax 语言表：扩展名 → 语言（供 tree-sitter / luaparse 与 code::syntax 使用）。
import { extname } from 'node:path'

export const SYNTAX_LANGS = [
  'rust',
  'go',
  'python',
  'ts',
  'js',
  'java',
  'cpp',
  'c',
  'csharp',
  'lua',
] as const

export type SyntaxLang = (typeof SYNTAX_LANGS)[number]

export const LANG_EXTS: Record<SyntaxLang, readonly string[]> = {
  rust: ['.rs'],
  go: ['.go'],
  python: ['.py'],
  ts: ['.ts', '.tsx', '.mts', '.cts'],
  js: ['.js', '.jsx', '.mjs', '.cjs'],
  java: ['.java'],
  cpp: ['.cpp', '.cc', '.cxx', '.hpp', '.hh', '.hxx'],
  c: ['.c', '.h'],
  csharp: ['.cs'],
  lua: ['.lua'],
}

const EXT_TO_LANG = new Map<string, SyntaxLang>()
for (const [lang, exts] of Object.entries(LANG_EXTS) as [SyntaxLang, readonly string[]][]) {
  for (const ext of exts) EXT_TO_LANG.set(ext, lang)
}

export const SKIP_DIR_NAMES = new Set([
  'node_modules',
  'dist',
  '.git',
  'target',
  'vendor',
  '__pycache__',
  '.turbo',
  '.codemap',
  'build',
  'out',
])

export function isSyntaxLang(raw: string): raw is SyntaxLang {
  return (SYNTAX_LANGS as readonly string[]).includes(raw)
}

export function detectSyntaxLang(filePath: string): SyntaxLang | null {
  const ext = extname(filePath).toLowerCase()
  return EXT_TO_LANG.get(ext) ?? null
}

export function fileMatchesLang(filePath: string, lang: SyntaxLang): boolean {
  const ext = extname(filePath).toLowerCase()
  if (LANG_EXTS[lang].includes(ext)) return true
  return lang === 'cpp' && ext === '.h'
}
