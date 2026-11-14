import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import { registerBuiltinTools } from '../src/business/tools'
import {
  buildCheckerArgv,
  compilerCandidates,
  detectSyntaxLang,
  fileMatchesLang,
  formatMissingCompilerError,
  pathDirs,
  resolveChecker,
} from '../src/business/tools/host/syntax-check-languages'
import {
  parseCheckerOutput,
  parseGccJson,
  parseParenDiagnostics,
  parseRustcJson,
} from '../src/business/tools/host/syntax-check-parse'
import {
  collectSourceFiles,
  createSyntaxCheckHandler,
  registerSyntaxCheckTool,
} from '../src/business/tools/host/syntax-check.tool'
import {
  decodeLspFrames,
  diagnosticsFromLspPublish,
  encodeLspMessage,
  LSP_SPECS,
  lspLanguageId,
} from '../src/business/tools/host/syntax-check-lsp'

const ctx = {
  requestId: 'r1',
  signal: new AbortController().signal,
  writableRoots: [] as string[],
}

const noEngine = { parseInProcess: async () => null } as const

describe('compiler SDK from env (no hardcoded install paths)', () => {
  it('pathDirs 只拆传入的 PATH，不追加写死目录', () => {
    // PATH 分隔符平台化（win32 ; / POSIX :）——语义是「只拆传入值、不追加目录」
    const dirs = ['/opt/custom/bin', '/tmp/sdk/bin']
    expect(pathDirs(dirs.join(delimiter))).toEqual(dirs)
    expect(pathDirs('/opt/only')).toEqual(['/opt/only'])
  })

  it('RUSTC / JAVA_HOME / GOROOT 来自环境变量', () => {
    const rust = compilerCandidates('rust', { RUSTC: '/opt/rust/bin/rustc' })
    expect(rust[0]).toBe('/opt/rust/bin/rustc')
    // win32：路径 join 产生反斜杠且追加 .exe；期望值同样用 join 构造，双平台断言
    const javac = process.platform === 'win32' ? 'javac.exe' : 'javac'
    expect(compilerCandidates('java', { JAVA_HOME: '/opt/jdk' })[0]).toBe(
      join('/opt/jdk', 'bin', javac),
    )
    const gofmt = process.platform === 'win32' ? 'gofmt.exe' : 'gofmt'
    expect(
      compilerCandidates('go', { GOROOT: '/opt/go' }).some(
        (c) => c === join('/opt/go', 'bin', gofmt),
      ),
    ).toBe(true)
  })

  it('显式 env 路径不存在时返回真实 no such file', () => {
    const r = resolveChecker('rust', { env: { RUSTC: '/no/such/rustc-xyz' } })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/RUSTC=\/no\/such\/rustc-xyz: no such file or directory/)
  })

  it('PATH 上找不到时说明 unset 的 SDK 变量', () => {
    const msg = formatMissingCompilerError('go', { PATH: '/empty' })
    expect(msg).toMatch(/gofmt not found/)
    expect(msg).toMatch(/GOROOT/)
    expect(msg).toMatch(/PATH lookup failed/)
  })
})

describe('language detect', () => {
  it('按扩展名识别基础语言', () => {
    expect(detectSyntaxLang('a.rs')).toBe('rust')
    expect(detectSyntaxLang('a.go')).toBe('go')
    expect(detectSyntaxLang('a.py')).toBe('python')
    expect(detectSyntaxLang('a.ts')).toBe('ts')
    expect(detectSyntaxLang('a.tsx')).toBe('ts')
    expect(detectSyntaxLang('a.js')).toBe('js')
    expect(detectSyntaxLang('a.java')).toBe('java')
    expect(detectSyntaxLang('a.cpp')).toBe('cpp')
    expect(detectSyntaxLang('a.c')).toBe('c')
    expect(detectSyntaxLang('a.h')).toBe('c')
    expect(detectSyntaxLang('a.cs')).toBe('csharp')
    expect(detectSyntaxLang('a.lua')).toBe('lua')
    expect(detectSyntaxLang('a.md')).toBeNull()
  })

  it('cpp 也接受 .h', () => {
    expect(fileMatchesLang('foo.h', 'cpp')).toBe(true)
    expect(fileMatchesLang('foo.c', 'cpp')).toBe(false)
  })
})

describe('checker argv', () => {
  it('rustc emit metadata json', () => {
    const { argv } = buildCheckerArgv('rust', 'rustc', '/w/a.rs', '/tmp/x')
    expect(argv).toContain('--error-format=json')
    expect(argv).toContain('--emit=metadata')
    expect(argv.at(-1)).toBe('/w/a.rs')
  })

  it('js 用 node --check；ts 用 tsc --noEmit --noResolve', () => {
    expect(buildCheckerArgv('js', 'node', 'a.js', '/t').argv).toEqual(['--check', 'a.js'])
    const ts = buildCheckerArgv('ts', 'tsc', 'a.ts', '/t').argv
    expect(ts).toContain('--noEmit')
    expect(ts).toContain('--noResolve')
  })
})

describe('LSP-shaped parsers', () => {
  it('rustc json 主 span', () => {
    const line = JSON.stringify({
      message: 'expected `;`, found `}`',
      level: 'error',
      code: { code: 'E0584' },
      spans: [
        {
          file_name: 'src/lib.rs',
          line_start: 4,
          column_start: 2,
          is_primary: true,
        },
      ],
    })
    expect(parseRustcJson(line)).toEqual([
      {
        file: 'src/lib.rs',
        line: 4,
        column: 2,
        severity: 'error',
        message: 'expected `;`, found `}`',
        source: 'rustc',
        code: 'E0584',
      },
    ])
  })

  it('gcc json caret', () => {
    const json = JSON.stringify([
      {
        kind: 'error',
        message: "expected ';' before '}' token",
        locations: [{ caret: { file: 'a.c', line: 3, column: 1 } }],
      },
    ])
    expect(parseGccJson(json)[0]).toMatchObject({
      file: 'a.c',
      line: 3,
      column: 1,
      severity: 'error',
      source: 'gcc',
    })
  })

  it('tsc / csc 括号定位', () => {
    const tsc = parseParenDiagnostics("src/a.ts(2,10): error TS1005: ',' expected.", 'tsc')
    expect(tsc[0]).toMatchObject({
      file: 'src/a.ts',
      line: 2,
      column: 10,
      code: 'TS1005',
      source: 'tsc',
    })
    const csc = parseParenDiagnostics('A.cs(1,18): error CS1002: ; expected', 'csc')
    expect(csc[0]).toMatchObject({ line: 1, column: 18, code: 'CS1002', source: 'csc' })
  })

  it('gofmt / python / node / luac / javac', () => {
    expect(
      parseCheckerOutput({
        lang: 'go',
        source: 'gofmt',
        file: 'a.go',
        stdout: 'package main\n',
        stderr: "a.go:3:1: expected 'package', found 'func'",
      })[0],
    ).toMatchObject({ file: 'a.go', line: 3, column: 1, source: 'gofmt' })

    expect(
      parseCheckerOutput({
        lang: 'python',
        source: 'py_compile',
        file: 'a.py',
        stdout: '',
        stderr: '  File "a.py", line 2\n    def (\nSyntaxError: invalid syntax',
      })[0],
    ).toMatchObject({ file: 'a.py', line: 2, message: 'SyntaxError: invalid syntax' })

    expect(
      parseCheckerOutput({
        lang: 'js',
        source: 'node',
        file: 'a.js',
        stdout: '',
        stderr: 'a.js:1\nlet =\nSyntaxError: Unexpected token',
      })[0],
    ).toMatchObject({ severity: 'error', source: 'node' })

    expect(
      parseCheckerOutput({
        lang: 'lua',
        source: 'luac',
        file: 'a.lua',
        stdout: '',
        stderr: "luac: a.lua:4: unexpected symbol near 'end'",
      })[0],
    ).toMatchObject({ file: 'a.lua', line: 4, source: 'luac' })

    expect(
      parseCheckerOutput({
        lang: 'java',
        source: 'javac',
        file: 'A.java',
        stdout: '',
        stderr: 'A.java:3: error: class, interface, or enum expected',
      })[0],
    ).toMatchObject({ file: 'A.java', line: 3, source: 'javac' })
  })
})

describe('collectSourceFiles', () => {
  it('跳过 node_modules 并按语言过滤', () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-syn-walk-'))
    mkdirSync(join(root, 'src'))
    mkdirSync(join(root, 'node_modules'))
    writeFileSync(join(root, 'src', 'a.ts'), 'export {}')
    writeFileSync(join(root, 'src', 'b.py'), 'x = 1')
    writeFileSync(join(root, 'node_modules', 'x.js'), 'ok')
    const all = collectSourceFiles(root)
    expect(all.files.some((f) => f.endsWith('a.ts'))).toBe(true)
    expect(all.files.some((f) => f.endsWith('b.py'))).toBe(true)
    expect(all.files.some((f) => f.includes('node_modules'))).toBe(false)
    const onlyTs = collectSourceFiles(root, 'ts')
    expect(onlyTs.files).toHaveLength(1)
    expect(onlyTs.files[0]!.endsWith('a.ts')).toBe(true)
  })
})

describe('code::syntax handler', () => {
  it('注册为 code 族内置工具', () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    expect(registry.get('code::syntax')?.definition.name).toBe('code::syntax')
    expect(registry.get('code::syntax')?.definition.category).toBe('code')
  })

  it('registerSyntaxCheckTool 幂等由 registry 保证', () => {
    const registry = new ToolRegistry()
    registerSyntaxCheckTool(registry)
    expect(() => registerSyntaxCheckTool(registry)).toThrow(/already registered/)
  })

  it('缺 path / 非法 language 报错', async () => {
    const handler = createSyntaxCheckHandler({
      ...noEngine,
      resolveLsp: () => null,
      resolveBin: () => '/bin/true',
      run: async () => ({ stdout: '', stderr: '', exitCode: 0, timedOut: false }),
    })
    const missing = await handler({}, ctx)
    expect(missing.isError).toBe(true)
    const bad = await handler({ path: 'a.ts', language: 'cobol' }, ctx)
    expect(bad.isError).toBe(true)
  })

  it('路径必须在 writable root 内', async () => {
    const handler = createSyntaxCheckHandler({
      ...noEngine,
      resolveLsp: () => null,
      resolveBin: () => '/bin/true',
      run: async () => ({ stdout: '', stderr: '', exitCode: 0, timedOut: false }),
    })
    const res = await handler(
      { path: '/etc/passwd' },
      { ...ctx, writableRoots: ['/tmp/waw-ws-only'] },
    )
    expect(res.isError).toBe(true)
    if (res.content[0]?.type === 'text')
      expect(res.content[0].text).toMatch(/outside writable roots/)
  })

  it('检查器缺失时 ok=false 并列出 missingCheckers', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-syn-miss-'))
    writeFileSync(join(root, 'a.rs'), 'fn main() {}')
    const handler = createSyntaxCheckHandler({
      ...noEngine,
      resolveLsp: () => null,
      resolveBin: () => null,
      run: async () => ({ stdout: '', stderr: '', exitCode: 0, timedOut: false }),
    })
    const res = await handler({ path: 'a.rs' }, { ...ctx, writableRoots: [root] })
    expect(res.isError).toBe(true)
    if (res.content[0]?.type === 'text') {
      const body = JSON.parse(res.content[0].text) as { missingCheckers: string[] }
      expect(body.missingCheckers[0]).toMatch(/rustc not found|no such file|ENOENT/)
      expect(body.missingCheckers[0]).toMatch(/rust/)
    }
  })

  it('有语法诊断时 isError，JSON 含 LSP 字段', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-syn-diag-'))
    writeFileSync(join(root, 'a.go'), 'package main')
    const handler = createSyntaxCheckHandler({
      ...noEngine,
      resolveLsp: () => null,
      resolveBin: () => '/usr/bin/gofmt',
      run: async () => ({
        stdout: '',
        stderr: "a.go:1:1: expected 'package', found 'foo'",
        exitCode: 2,
        timedOut: false,
      }),
    })
    const res = await handler({ path: 'a.go' }, { ...ctx, writableRoots: [root] })
    expect(res.isError).toBe(true)
    if (res.content[0]?.type === 'text') {
      const body = JSON.parse(res.content[0].text) as {
        ok: boolean
        diagnostics: Array<{ line: number; severity: string }>
      }
      expect(body.ok).toBe(false)
      expect(body.diagnostics[0]).toMatchObject({ line: 1, severity: 'error' })
    }
  })

  it('spawn ENOENT 原样返回解释器缺失错误', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-syn-enoent-'))
    writeFileSync(join(root, 'a.rs'), 'fn main() {}')
    const handler = createSyntaxCheckHandler({
      ...noEngine,
      resolveLsp: () => null,
      resolveBin: () => '/no/such/rustc',
      run: async () => ({
        stdout: '',
        stderr: 'spawn /no/such/rustc ENOENT',
        exitCode: null,
        timedOut: false,
        spawnError: 'ENOENT',
      }),
    })
    const res = await handler({ path: 'a.rs' }, { ...ctx, writableRoots: [root] })
    expect(res.isError).toBe(true)
    if (res.content[0]?.type === 'text') {
      const body = JSON.parse(res.content[0].text) as { diagnostics: Array<{ message: string }> }
      expect(body.diagnostics[0]?.message).toBe('spawn /no/such/rustc ENOENT')
    }
  })

  it('干净文件 ok=true', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-syn-ok-'))
    writeFileSync(join(root, 'a.js'), 'const x = 1\n')
    const handler = createSyntaxCheckHandler({
      ...noEngine,
      resolveLsp: () => null,
      resolveBin: () => '/usr/bin/node',
      run: async () => ({ stdout: '', stderr: '', exitCode: 0, timedOut: false }),
    })
    const res = await handler({ path: 'a.js' }, { ...ctx, writableRoots: [root] })
    expect(res.isError).toBeFalsy()
    if (res.content[0]?.type === 'text') {
      const body = JSON.parse(res.content[0].text) as { ok: boolean; filesChecked: number }
      expect(body.ok).toBe(true)
      expect(body.filesChecked).toBe(1)
    }
  })
})

describe('code::syntax live checkers on this machine', () => {
  const handler = createSyntaxCheckHandler({ resolveLsp: () => null, resolveBin: () => null })

  async function checkFile(
    name: string,
    source: string,
  ): Promise<{
    ok: boolean
    diagnostics: Array<{ message: string; line: number }>
    missingCheckers?: string[]
  }> {
    const root = mkdtempSync(join(tmpdir(), 'waw-syn-live-'))
    writeFileSync(join(root, name), source)
    const res = await handler({ path: name }, { ...ctx, writableRoots: [root] })
    if (res.content[0]?.type !== 'text') throw new Error('expected text')
    return JSON.parse(res.content[0].text) as {
      ok: boolean
      diagnostics: Array<{ message: string; line: number }>
      missingCheckers?: string[]
    }
  }

  it.each([
    ['js', 'bad.js', 'const =\n'],
    ['python', 'bad.py', 'def (\n'],
    ['ts', 'bad.ts', 'const x: = 1\n'],
    ['c', 'bad.c', 'int main(void) { return }\n'],
    ['cpp', 'bad.cpp', 'int main() { int x = }\n'],
    ['java', 'Bad.java', 'class Bad { void f( }\n'],
    ['rust', 'bad.rs', 'fn broken( {\n'],
    ['go', 'bad.go', 'func (\n'],
    ['csharp', 'Bad.cs', 'class A {\n'],
    ['lua', 'bad.lua', 'function (\n'],
  ] as const)('进程内 %s 能抓住非法语法', async (_lang, file, src) => {
    const body = await checkFile(file, src)
    expect(body.missingCheckers ?? []).toEqual([])
    expect(body.ok).toBe(false)
    expect(body.diagnostics.length).toBeGreaterThan(0)
    expect(body.diagnostics[0]?.backend).toBe('parser')
  })

  it.each([
    ['js', 'ok.js', 'const x = 1\n'],
    ['python', 'ok.py', 'x = 1\n'],
    ['c', 'ok.c', 'int main(void) { return 0; }\n'],
    ['cpp', 'ok.cpp', 'int main() { return 0; }\n'],
    ['rust', 'ok.rs', 'pub fn foo() {}\n'],
    ['lua', 'ok.lua', 'return 1\n'],
  ] as const)('进程内 %s 对合法文件 ok', async (_lang, file, src) => {
    const body = await checkFile(file, src)
    expect(body.missingCheckers ?? []).toEqual([])
    expect(body.ok).toBe(true)
    expect(body.diagnostics.filter((d) => d.message.toLowerCase().includes('error'))).toHaveLength(
      0,
    )
  })
})

describe('LSP mapping and framing', () => {
  it('语言表对齐 nvim-lspconfig / agent-lsp 的 cmd', () => {
    expect(LSP_SPECS.rust.bins[0]).toBe('rust-analyzer')
    expect(LSP_SPECS.go.bins[0]).toBe('gopls')
    expect(LSP_SPECS.python.bins[0]).toBe('pyright-langserver')
    expect(LSP_SPECS.python.args).toEqual(['--stdio'])
    expect(LSP_SPECS.ts.bins[0]).toBe('typescript-language-server')
    expect(LSP_SPECS.js.bins[0]).toBe('typescript-language-server')
    expect(LSP_SPECS.c.bins[0]).toBe('clangd')
    expect(LSP_SPECS.cpp.bins[0]).toBe('clangd')
    expect(LSP_SPECS.java.bins[0]).toBe('jdtls')
    expect(LSP_SPECS.csharp.bins[0]).toBe('csharp-ls')
    expect(LSP_SPECS.lua.bins[0]).toBe('lua-language-server')
    expect(lspLanguageId('a.tsx', 'ts')).toBe('typescriptreact')
    expect(lspLanguageId('a.rs', 'rust')).toBe('rust')
  })

  it('Content-Length 帧编解码', () => {
    const payload = { jsonrpc: '2.0', method: 'initialized', params: {} }
    const framed = encodeLspMessage(payload)
    const { messages, rest } = decodeLspFrames(framed)
    expect(rest.length).toBe(0)
    expect(messages).toEqual([payload])
  })

  it('publishDiagnostics 0-based → 1-based', () => {
    const diags = diagnosticsFromLspPublish(
      {
        uri: 'file:///tmp/a.rs',
        diagnostics: [
          {
            message: 'expected `;`',
            severity: 1,
            source: 'rust-analyzer',
            range: { start: { line: 3, character: 9 } },
          },
        ],
      },
      '/tmp/a.rs',
      'rust-analyzer',
    )
    expect(diags[0]).toMatchObject({
      file: '/tmp/a.rs',
      line: 4,
      column: 10,
      severity: 'error',
      backend: 'lsp',
      source: 'rust-analyzer',
    })
  })
})

describe('code::syntax LSP 优先、编译器兜底', () => {
  it('LSP 返回诊断时不再跑编译器', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-syn-lsp-'))
    writeFileSync(join(root, 'a.rs'), 'fn x() {')
    let compilerRan = false
    const handler = createSyntaxCheckHandler({
      ...noEngine,
      resolveLsp: () => ({ cmd: '/fake/rust-analyzer', args: [] }),
      queryLsp: async () => [
        {
          file: join(root, 'a.rs'),
          line: 1,
          column: 9,
          severity: 'error',
          message: 'expected `}`',
          source: 'rust-analyzer',
          backend: 'lsp',
        },
      ],
      resolveBin: () => '/usr/bin/rustc',
      run: async () => {
        compilerRan = true
        return { stdout: '', stderr: '', exitCode: 0, timedOut: false }
      },
    })
    const res = await handler({ path: 'a.rs' }, { ...ctx, writableRoots: [root] })
    expect(compilerRan).toBe(false)
    expect(res.isError).toBe(true)
    if (res.content[0]?.type === 'text') {
      const body = JSON.parse(res.content[0].text) as {
        diagnostics: Array<{ backend: string; source: string }>
      }
      expect(body.diagnostics[0]).toMatchObject({ backend: 'lsp', source: 'rust-analyzer' })
    }
  })

  it('LSP 无响应时退回编译器', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-syn-fb-'))
    writeFileSync(join(root, 'a.js'), 'const =\n')
    let compilerRan = false
    const handler = createSyntaxCheckHandler({
      ...noEngine,
      resolveLsp: () => ({ cmd: '/fake/ts-ls', args: ['--stdio'] }),
      queryLsp: async () => null,
      resolveBin: () => '/usr/bin/node',
      run: async () => {
        compilerRan = true
        return {
          stdout: '',
          stderr: 'a.js:1\nSyntaxError: Unexpected token',
          exitCode: 1,
          timedOut: false,
        }
      },
    })
    const res = await handler({ path: 'a.js' }, { ...ctx, writableRoots: [root] })
    expect(compilerRan).toBe(true)
    expect(res.isError).toBe(true)
    if (res.content[0]?.type === 'text') {
      const body = JSON.parse(res.content[0].text) as {
        diagnostics: Array<{ backend?: string }>
      }
      expect(body.diagnostics[0]?.backend).toBe('compiler')
    }
  })
})
