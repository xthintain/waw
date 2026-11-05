/**
 * `/init` 的只读项目扫描。
 *
 * 目的不是产出最终结论，而是给确认面板一份**可勾选、可复述**的清单：
 * 分类（目录/包）、模块（文件名 + 导出符号）、关键读写点、manifest。
 * 模型接手后会用自己的 `code::map` + `rg` + `read_file` 复核，所以这里
 * 允许抽样（有硬上限），但必须**确定性**——同样的仓库得到同样的顺序，
 * 用户勾选过的范围才能稳定复现。
 *
 * 只做正则抽取，不解析 AST：本文件的输出只是「疑点列表」，不是编译器。
 * 不写任何文件，不启动子进程（`rg --files` 只枚举路径）。
 */
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface InitCategory {
  name: string
  dirs: number
  files: number
}

export interface InitModule {
  path: string
  language: string
  /** index / main / cli 开头，或 Go 的 cmd 子目录 main.go — 入口候选。 */
  entry: boolean
  exports: string[]
  imports: string[]
}

export type InitIoKind = 'read_file' | 'write_file' | 'network' | 'db' | 'shell'

export interface InitIoPoint {
  kind: InitIoKind
  file: string
  line: number
  snippet: string
}

export interface InitManifest {
  path: string
  name?: string
  scripts?: string[]
}

export interface InitScan {
  root: string
  scannedAt: string
  categories: InitCategory[]
  modules: InitModule[]
  ioPoints: InitIoPoint[]
  manifests: InitManifest[]
  /** 任一上限被触发：UI 要明示「仅抽样」。 */
  truncated: boolean
}

export interface InitScanOptions {
  /** 分类取几段路径（1–4）。默认 2：`services/agent-service` 而不是 `services`。 */
  depth?: number
  maxFiles?: number
  maxModules?: number
  maxIoPoints?: number
}

/** 目录名过于宽泛，单独当分类没有信息量。 */
const GROUP_DIRS = new Set([
  'services',
  'packages',
  'desktop',
  'native',
  'apps',
  'infra',
  'scripts',
  'tools',
  'test',
  'tests',
])

/** 默认排除：构建产物、依赖、缓存，以及 vendor 的上游 VS Code 树。 */
const EXCLUDED_NAMES = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  '.git',
  '.turbo',
  '.codemap',
  '.next',
  '.cache',
  'vendor',
])
const EXCLUDED_PATHS = ['desktop/vscode']

const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.mjs',
  '.cjs',
  '.go',
  '.py',
  '.rs',
  '.java',
  '.kt',
  '.cs',
])

const DEFAULT_MAX_FILES = 5_000
const DEFAULT_MAX_MODULES = 240
const DEFAULT_MAX_IO_POINTS = 120
const MAX_SYMBOLS = 15
const MAX_IMPORTS = 12
const MAX_READ_BYTES = 128 << 10
const MAX_SNIPPET = 160

export function languageOf(file: string): string {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.ts' || ext === '.tsx' || ext === '.mts' || ext === '.cts') return 'ts'
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return 'js'
  if (ext === '.go') return 'go'
  if (ext === '.py') return 'py'
  if (ext === '.rs') return 'rust'
  if (ext === '.java' || ext === '.kt') return 'jvm'
  if (ext === '.cs') return 'csharp'
  return ext.replace(/^\./, '') || 'unknown'
}

function isSource(file: string): boolean {
  return SOURCE_EXTENSIONS.has(path.extname(file).toLowerCase())
}

function isExcluded(rel: string): boolean {
  if (EXCLUDED_PATHS.some((p) => rel === p || rel.startsWith(`${p}/`))) return true
  return rel.split('/').some((part) => EXCLUDED_NAMES.has(part))
}

/** `rg --files` 遵守 .gitignore；失败（未安装/超限）时退化为有界遍历。 */
async function enumerateFiles(
  root: string,
  maxFiles: number,
): Promise<{ files: string[]; truncated: boolean }> {
  const globs = [
    '!node_modules/**',
    '!**/node_modules/**',
    '!dist/**',
    '!**/dist/**',
    '!coverage/**',
    '!**/coverage/**',
    '!.git/**',
    '!desktop/vscode/**',
  ]
  try {
    const { stdout } = await execFileAsync(
      'rg',
      ['--files', '--no-messages', ...globs.flatMap((g) => ['--glob', g]), '.'],
      { cwd: root, maxBuffer: 8 << 20, timeout: 10_000 },
    )
    const files = stdout
      .split('\n')
      .map((line) => line.trim().replace(/^\.\//, ''))
      .filter((line) => line && !line.startsWith('../'))
      .sort()
    const kept = files.filter((file) => !isExcluded(file))
    return { files: kept.slice(0, maxFiles), truncated: kept.length > maxFiles }
  } catch {
    return walkFiles(root, maxFiles)
  }
}

function walkFiles(root: string, maxFiles: number): { files: string[]; truncated: boolean } {
  const files: string[] = []
  let truncated = false
  const stack: string[] = ['']
  while (stack.length > 0) {
    const relDir = stack.pop()!
    const absDir = path.join(root, relDir)
    let entries
    try {
      entries = readdirSync(absDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name
      if (isExcluded(rel)) continue
      if (entry.isDirectory()) {
        stack.push(rel)
        continue
      }
      if (!entry.isFile()) continue
      if (files.length >= maxFiles) {
        truncated = true
        break
      }
      files.push(rel)
    }
    if (truncated) break
  }
  return { files: files.sort(), truncated }
}

function readSource(root: string, rel: string): string | undefined {
  try {
    const abs = path.join(root, rel)
    if (statSync(abs).size > MAX_READ_BYTES) {
      return readFileSync(abs).subarray(0, MAX_READ_BYTES).toString('utf8')
    }
    return readFileSync(abs, 'utf8')
  } catch {
    return undefined
  }
}

function unique(rows: string[]): string[] {
  return [...new Set(rows)]
}

/** TS/JS 的导出名：声明式 + `export { a, b as c }`。 */
function tsExports(source: string): string[] {
  const names: string[] = []
  const decl =
    /export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g
  for (const match of source.matchAll(decl)) names.push(match[1]!)
  const list = /export\s*\{([^}]*)\}/g
  for (const match of source.matchAll(list)) {
    for (const part of match[1]!.split(',')) {
      const name = part
        .trim()
        .split(/\s+as\s+/)
        .pop()
        ?.trim()
      if (name && /^[A-Za-z_$][\w$]*$/.test(name)) names.push(name)
    }
  }
  return names
}

function goExports(source: string): string[] {
  const names: string[] = []
  const decl = /^(?:func|type)\s+(?:\([^)]*\)\s*)?([A-Z][\w]*)/gm
  for (const match of source.matchAll(decl)) names.push(match[1]!)
  return names
}

function pyExports(source: string): string[] {
  const names: string[] = []
  const decl = /^(?:def|class)\s+([A-Za-z_]\w*)/gm
  for (const match of source.matchAll(decl)) names.push(match[1]!)
  return names
}

export function exportsOf(source: string, language: string): string[] {
  const names =
    language === 'go'
      ? goExports(source)
      : language === 'py'
        ? pyExports(source)
        : language === 'ts' || language === 'js'
          ? tsExports(source)
          : []
  return unique(names).slice(0, MAX_SYMBOLS)
}

export function importsOf(source: string, language: string): string[] {
  const modules: string[] = []
  if (language === 'ts' || language === 'js' || language === 'rust') {
    const esm = /(?:from\s+|require\(\s*)['"]([^'"]+)['"]/g
    for (const match of source.matchAll(esm)) modules.push(match[1]!)
  } else if (language === 'go') {
    const imports = /^\s*(?:import\s+)?(?:[\w.]+\s+)?"([^"]+)"/gm
    for (const match of source.matchAll(imports)) modules.push(match[1]!)
  } else if (language === 'py') {
    const imports = /^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/gm
    for (const match of source.matchAll(imports)) modules.push(match[1] ?? match[2]!)
  }
  return unique(modules).slice(0, MAX_IMPORTS)
}

const IO_PATTERNS: Array<{ kind: InitIoKind; re: RegExp }> = [
  { kind: 'read_file', re: /\b(readFile|readFileSync|createReadStream|readJson|readdirSync)\b/ },
  {
    kind: 'write_file',
    re: /\b(writeFile|writeFileSync|appendFile|createWriteStream|mkdirSync|unlinkSync|rmSync)\b/,
  },
  { kind: 'network', re: /\b(fetch\(|axios|WebSocket|http\.request|https\.request|listen\()/ },
  { kind: 'db', re: /\b(prisma\.[a-zA-Z]+|\.query\(|\.execute\(|SELECT\s|INSERT\s|UPDATE\s)/ },
  { kind: 'shell', re: /\b(spawn|execFile|execSync|execa|shell::exec)\b|child_process/ },
]

export function ioPointsOf(file: string, source: string): InitIoPoint[] {
  const points: InitIoPoint[] = []
  const seen = new Set<string>()
  const lines = source.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!
    if (!line.trim() || line.trimStart().startsWith('//') || line.trimStart().startsWith('*')) {
      continue
    }
    for (const pattern of IO_PATTERNS) {
      if (!pattern.re.test(line)) continue
      const key = `${pattern.kind}:${index + 1}`
      if (seen.has(key)) continue
      seen.add(key)
      points.push({
        kind: pattern.kind,
        file,
        line: index + 1,
        snippet: line.trim().slice(0, MAX_SNIPPET),
      })
      // 一行算一个读写点；同一行同时命中多个模式时只报第一类，避免噪声。
      break
    }
  }
  return points
}

function isEntry(file: string): boolean {
  const base = path.basename(file).toLowerCase()
  return (
    /^(index|main|cli)\.(ts|tsx|mts|cts|js|mjs|cjs|go|py)$/.test(base) ||
    /(^|\/)cmd\/[^/]+\/main\.go$/.test(file)
  )
}

/** 分类名：宽泛目录取两段（`services/agent-service`），其余取首段。 */
export function categoryOf(rel: string, depth: number): string {
  const parts = rel.split('/')
  const first = parts[0] ?? rel
  if (parts.length > 1 && GROUP_DIRS.has(first)) {
    return parts.slice(0, Math.min(depth, parts.length)).join('/')
  }
  return first
}

function collectManifests(root: string, files: string[]): InitManifest[] {
  const rows: InitManifest[] = []
  for (const rel of files) {
    if (path.basename(rel) !== 'package.json') continue
    if (rel.split('/').length > 4) continue
    const source = readSource(root, rel)
    if (!source) continue
    try {
      const parsed = JSON.parse(source) as { name?: unknown; scripts?: unknown }
      const scripts =
        parsed.scripts && typeof parsed.scripts === 'object' && !Array.isArray(parsed.scripts)
          ? Object.keys(parsed.scripts as Record<string, unknown>).slice(0, 20)
          : undefined
      rows.push({
        path: rel,
        ...(typeof parsed.name === 'string' ? { name: parsed.name } : {}),
        ...(scripts ? { scripts } : {}),
      })
    } catch {
      // 非 JSON 的 package.json（模板/损坏）留给模型看，不当扫描失败。
    }
    if (rows.length >= 40) break
  }
  return rows.sort((a, b) => a.path.localeCompare(b.path))
}

export async function scanProject(
  root: string,
  options: InitScanOptions = {},
): Promise<InitScan> {
  const absRoot = path.resolve(root)
  if (!existsSync(absRoot) || !statSync(absRoot).isDirectory()) {
    throw new Error(`not a directory: ${absRoot}`)
  }
  const depth = Math.min(4, Math.max(1, Math.trunc(options.depth ?? 2)))
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES
  const maxModules = options.maxModules ?? DEFAULT_MAX_MODULES
  const maxIoPoints = options.maxIoPoints ?? DEFAULT_MAX_IO_POINTS

  const { files, truncated: filesTruncated } = await enumerateFiles(absRoot, maxFiles)
  const sources = files.filter(isSource)

  const categories = new Map<string, { dirs: Set<string>; files: number }>()
  for (const rel of files) {
    const name = categoryOf(rel, depth)
    const entry = categories.get(name) ?? { dirs: new Set<string>(), files: 0 }
    entry.files += 1
    const dir = path.posix.dirname(rel)
    if (dir !== '.' && dir !== name) entry.dirs.add(dir)
    categories.set(name, entry)
  }

  const moduleFiles = sources.slice(0, maxModules)
  const modules: InitModule[] = []
  const ioPoints: InitIoPoint[] = []
  let ioTruncated = false

  for (const rel of moduleFiles) {
    const source = readSource(absRoot, rel)
    if (source === undefined) continue
    const language = languageOf(rel)
    modules.push({
      path: rel,
      language,
      entry: isEntry(rel),
      exports: exportsOf(source, language),
      imports: importsOf(source, language),
    })
    if (ioPoints.length < maxIoPoints) {
      const remaining = maxIoPoints - ioPoints.length
      const found = ioPointsOf(rel, source)
      ioPoints.push(...found.slice(0, remaining))
      if (found.length > remaining) ioTruncated = true
    } else {
      ioTruncated = true
    }
  }

  return {
    root: absRoot,
    scannedAt: new Date().toISOString(),
    categories: [...categories.entries()]
      .map(([name, entry]) => ({ name, dirs: entry.dirs.size, files: entry.files }))
      .sort((a, b) => b.files - a.files || a.name.localeCompare(b.name)),
    modules,
    ioPoints,
    manifests: collectManifests(absRoot, files),
    truncated: filesTruncated || sources.length > moduleFiles.length || ioTruncated,
  }
}
