// code::syntax 语言表：扩展名 → 语言；编译器/SDK 只从环境变量与 PATH 解析，不写死安装路径。
import { existsSync } from 'node:fs'
import { delimiter, dirname, extname, join } from 'node:path'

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

export interface CheckerSpec {
  lang: SyntaxLang
  /** PATH / env 候选可执行文件名，按优先级 */
  bins: string[]
  source: string
}

export const CHECKER_SPECS: Record<SyntaxLang, CheckerSpec> = {
  rust: { lang: 'rust', bins: ['rustc'], source: 'rustc' },
  go: { lang: 'go', bins: ['gofmt'], source: 'gofmt' },
  python: { lang: 'python', bins: ['python3', 'python'], source: 'py_compile' },
  ts: { lang: 'ts', bins: ['tsc'], source: 'tsc' },
  js: { lang: 'js', bins: ['node'], source: 'node' },
  java: { lang: 'java', bins: ['javac'], source: 'javac' },
  cpp: { lang: 'cpp', bins: ['g++', 'clang++', 'c++'], source: 'cxx' },
  c: { lang: 'c', bins: ['gcc', 'clang', 'cc'], source: 'cc' },
  csharp: { lang: 'csharp', bins: ['csc', 'mcs'], source: 'csc' },
  lua: { lang: 'lua', bins: ['luac', 'luajit'], source: 'luac' },
}

/** 各语言在环境里常见的「指向可执行文件」或「SDK 根目录」变量名（只读 env，不写死路径）。 */
export const SDK_ENV_KEYS: Record<SyntaxLang, readonly string[]> = {
  rust: ['RUSTC', 'SYNTAX_RUSTC', 'CARGO_HOME'],
  go: ['SYNTAX_GOFMT', 'GOROOT', 'GOBIN', 'GOTOOLDIR'],
  python: ['SYNTAX_PYTHON', 'PYTHON', 'PYTHON3', 'VIRTUAL_ENV'],
  ts: ['SYNTAX_TSC'],
  js: ['SYNTAX_NODE', 'NODE', 'NODE_BINARY'],
  java: ['SYNTAX_JAVAC', 'JAVA_HOME'],
  cpp: ['SYNTAX_CXX', 'CXX'],
  c: ['SYNTAX_CC', 'CC'],
  csharp: ['SYNTAX_CSC', 'CSC', 'DOTNET_ROOT'],
  lua: ['SYNTAX_LUAC', 'LUAC', 'LUA'],
}

export function pathDirs(pathEnv = process.env.PATH ?? ''): string[] {
  return pathEnv.split(delimiter).filter(Boolean)
}

export function whichBin(
  name: string,
  opts?: { env?: NodeJS.ProcessEnv; which?: (name: string) => string | null },
): string | null {
  const env = opts?.env ?? process.env
  const which =
    opts?.which ??
    ((n: string) => {
      if (!n) return null
      // 显式路径（含 win32 反斜杠）或相对路径：按原样 existsSync
      if (n.includes('/') || n.includes('\\') || n.startsWith('.')) return existsSync(n) ? n : null
      // win32：优先 .exe（原生可执行，spawn 直接可跑：node.exe/rustc.exe/g++.exe…）；
      // 无扩展名裸文件保留（npm .bin 的 tsc 走 materializeCheckerCommand 重写为 node 脚本）；
      // .cmd/.bat 需 shell 才能执行，不作候选。
      const names = process.platform === 'win32' ? [`${n}.exe`, n] : [n]
      for (const dir of pathDirs(env.PATH)) {
        for (const cand of names) {
          const p = join(dir, cand)
          if (existsSync(p)) return p
        }
      }
      return null
    })
  return which(name)
}

function exe(name: string): string {
  return process.platform === 'win32' && !name.endsWith('.exe') ? `${name}.exe` : name
}

function binUnderHome(home: string | undefined, ...names: string[]): string[] {
  const root = home?.trim()
  if (!root) return []
  return names.map((n) => join(root, 'bin', exe(n)))
}

/** Python 虚拟环境：POSIX 在 <venv>/bin，win32 在 <venv>/Scripts。 */
function venvBins(home: string | undefined, ...names: string[]): string[] {
  const root = home?.trim()
  if (!root) return []
  const subdir = process.platform === 'win32' ? 'Scripts' : 'bin'
  return names.map((n) => join(root, subdir, exe(n)))
}

/** 从当前进程环境收集候选：显式路径变量 → SDK 根/bin → PATH 上的命令名。 */
export function compilerCandidates(
  lang: SyntaxLang,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const add = (list: string[], v?: string): void => {
    const t = v?.trim()
    if (t) list.push(t)
  }
  const out: string[] = []
  switch (lang) {
    case 'rust':
      add(out, env.RUSTC)
      add(out, env.SYNTAX_RUSTC)
      out.push(...binUnderHome(env.CARGO_HOME, 'rustc'))
      out.push('rustc')
      break
    case 'go':
      add(out, env.SYNTAX_GOFMT)
      out.push(...binUnderHome(env.GOROOT, 'gofmt', 'go'))
      add(out, env.GOBIN ? join(env.GOBIN.trim(), exe('gofmt')) : undefined)
      add(out, env.GOTOOLDIR ? join(env.GOTOOLDIR.trim(), exe('gofmt')) : undefined)
      out.push('gofmt', 'go')
      break
    case 'python':
      add(out, env.SYNTAX_PYTHON)
      add(out, env.PYTHON)
      add(out, env.PYTHON3)
      out.push(...venvBins(env.VIRTUAL_ENV, 'python3', 'python'))
      out.push('python3', 'python')
      break
    case 'ts':
      add(out, env.SYNTAX_TSC)
      out.push('tsc')
      break
    case 'js':
      add(out, env.SYNTAX_NODE)
      add(out, env.NODE)
      add(out, env.NODE_BINARY)
      out.push('node')
      break
    case 'java':
      add(out, env.SYNTAX_JAVAC)
      out.push(...binUnderHome(env.JAVA_HOME, 'javac'))
      out.push('javac')
      break
    case 'cpp':
      add(out, env.SYNTAX_CXX)
      add(out, env.CXX)
      out.push('g++', 'clang++', 'c++')
      break
    case 'c':
      add(out, env.SYNTAX_CC)
      add(out, env.CC)
      out.push('gcc', 'clang', 'cc')
      break
    case 'csharp':
      add(out, env.SYNTAX_CSC)
      add(out, env.CSC)
      out.push(...binUnderHome(env.DOTNET_ROOT, 'dotnet'))
      out.push('csc', 'mcs')
      break
    case 'lua':
      add(out, env.SYNTAX_LUAC)
      add(out, env.LUAC)
      add(out, env.LUA)
      out.push('luac', 'luajit', 'lua')
      break
  }
  return [...new Set(out)]
}

export type ResolveCompilerResult = { ok: true; bin: string } | { ok: false; error: string }

export function formatMissingCompilerError(
  lang: SyntaxLang,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const keys = SDK_ENV_KEYS[lang]
  const unset = keys.filter((k) => !env[k]?.trim())
  const setButMissing = keys.filter((k) => {
    const v = env[k]?.trim()
    if (!v) return false
    if (v.includes('/') || v.includes('\\')) return !existsSync(v)
    return false
  })
  const parts = [
    `${CHECKER_SPECS[lang].bins[0]} not found for ${lang}`,
    unset.length ? `unset: ${unset.join(',')}` : '',
    setButMissing.length
      ? `env path missing: ${setButMissing.map((k) => `${k}=${env[k]}`).join('; ')}`
      : '',
    `PATH lookup failed`,
  ].filter(Boolean)
  return parts.join('. ')
}

function isExplicitPath(c: string): boolean {
  return c.includes('/') || c.includes('\\')
}

export function resolveChecker(
  lang: SyntaxLang,
  opts?: { env?: NodeJS.ProcessEnv; which?: (name: string) => string | null },
): ResolveCompilerResult {
  const env = opts?.env ?? process.env
  const candidates = compilerCandidates(lang, env)
  const explicit = candidates.filter(isExplicitPath)
  for (const c of explicit) {
    if (existsSync(c)) return { ok: true, bin: c }
  }
  if (explicit.length > 0) {
    const c = explicit[0]!
    const fromEnv = SDK_ENV_KEYS[lang].find((k) => env[k]?.trim() === c)
    return {
      ok: false,
      error: fromEnv
        ? `${fromEnv}=${c}: no such file or directory`
        : `${c}: no such file or directory`,
    }
  }
  for (const name of candidates) {
    if (isExplicitPath(name)) continue
    const hit = whichBin(name, opts)
    if (hit) return { ok: true, bin: hit }
  }
  return { ok: false, error: formatMissingCompilerError(lang, env) }
}

/** node_modules/.bin/tsc 是 shell 包装；真正入口是 typescript/bin/tsc（node 脚本）。 */
export function materializeCheckerCommand(
  lang: SyntaxLang,
  bin: string,
  argv: string[],
): { cmd: string; argv: string[] } {
  if (lang !== 'ts') return { cmd: bin, argv }
  let js = bin
  if (bin.endsWith(`${join('.bin', 'tsc')}`) || /[/\\]\.bin[/\\]tsc$/.test(bin)) {
    const alt = join(dirname(bin), '..', 'typescript', 'bin', 'tsc')
    if (existsSync(alt)) js = alt
  }
  if (
    js.endsWith(`${join('typescript', 'bin', 'tsc')}`) ||
    /typescript[/\\]bin[/\\]tsc$/.test(js)
  ) {
    return { cmd: process.execPath, argv: [js, ...argv] }
  }
  return { cmd: bin, argv }
}

/** jsx 不能用 node --check，改走 tsc。 */
export function checkerLangForFile(filePath: string, lang: SyntaxLang): SyntaxLang {
  const ext = extname(filePath).toLowerCase()
  if (lang === 'js' && (ext === '.jsx' || ext === '.tsx')) return 'ts'
  return lang
}

export function buildCheckerArgv(
  lang: SyntaxLang,
  bin: string,
  file: string,
  tmpDir: string,
): { argv: string[]; cwd?: string } {
  switch (lang) {
    case 'rust':
      return {
        argv: [
          '--edition=2021',
          '--crate-type',
          'lib',
          '--error-format=json',
          '--emit=metadata',
          '--out-dir',
          tmpDir,
          file,
        ],
      }
    case 'go':
      return { argv: ['-e', file] }
    case 'python':
      return { argv: ['-m', 'py_compile', file] }
    case 'ts':
      return {
        argv: [
          '--noEmit',
          '--pretty',
          'false',
          '--skipLibCheck',
          '--noResolve',
          '--jsx',
          'react-jsx',
          '--target',
          'ES2022',
          '--module',
          'ESNext',
          '--allowJs',
          file,
        ],
      }
    case 'js':
      return { argv: ['--check', file] }
    case 'java':
      return { argv: ['-Xlint:none', '-proc:none', '-d', tmpDir, file] }
    case 'cpp':
      return {
        argv: ['-fsyntax-only', '-fno-diagnostics-color', '-std=c++17', file],
      }
    case 'c':
      return {
        argv: ['-fsyntax-only', '-fno-diagnostics-color', '-std=c11', file],
      }
    case 'csharp':
      return { argv: ['-nologo', '-t:library', `-out:${join(tmpDir, 'out.dll')}`, file] }
    case 'lua':
      return bin.endsWith('luajit') ? { argv: ['-bl', file] } : { argv: ['-p', file] }
    default:
      return { argv: [file] }
  }
}

export function checkerEnv(
  lang: SyntaxLang,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base }
  if (lang === 'python') env.PYTHONDONTWRITEBYTECODE = '1'
  return env
}
