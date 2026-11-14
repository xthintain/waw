// code::syntax 的 LSP 优先路径。
// 映射抄自 nvim-lspconfig / agent-lsp（GitHub）：语言 → 成熟语言服务器 cmd。
// 协议：JSON-RPC + Content-Length（microsoft/language-server-protocol）。
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { whichBin, type SyntaxLang } from './syntax-check-languages'
import type { DiagnosticSeverity, SyntaxDiagnostic } from './syntax-check-parse'

export interface LspServerSpec {
  /** PATH 上的可执行文件，按优先级 */
  bins: string[]
  args: string[]
  envKey?: string
}

/** 与 agent-lsp / nvim-lspconfig 对齐的本机 LSP 表。 */
export const LSP_SPECS: Record<SyntaxLang, LspServerSpec> = {
  rust: { bins: ['rust-analyzer'], args: [], envKey: 'SYNTAX_LSP_RUST' },
  go: { bins: ['gopls'], args: [], envKey: 'SYNTAX_LSP_GO' },
  python: {
    bins: ['pyright-langserver', 'basedpyright-langserver'],
    args: ['--stdio'],
    envKey: 'SYNTAX_LSP_PYTHON',
  },
  ts: {
    bins: ['typescript-language-server'],
    args: ['--stdio'],
    envKey: 'SYNTAX_LSP_TS',
  },
  js: {
    bins: ['typescript-language-server'],
    args: ['--stdio'],
    envKey: 'SYNTAX_LSP_TS',
  },
  java: { bins: ['jdtls'], args: [], envKey: 'SYNTAX_LSP_JAVA' },
  cpp: { bins: ['clangd'], args: [], envKey: 'SYNTAX_LSP_CLANGD' },
  c: { bins: ['clangd'], args: [], envKey: 'SYNTAX_LSP_CLANGD' },
  csharp: { bins: ['csharp-ls'], args: [], envKey: 'SYNTAX_LSP_CSHARP' },
  lua: { bins: ['lua-language-server'], args: [], envKey: 'SYNTAX_LSP_LUA' },
}

export function lspLanguageId(filePath: string, lang: SyntaxLang): string {
  const ext = extname(filePath).toLowerCase()
  if (ext === '.tsx') return 'typescriptreact'
  if (ext === '.jsx') return 'javascriptreact'
  const ids: Record<SyntaxLang, string> = {
    rust: 'rust',
    go: 'go',
    python: 'python',
    ts: 'typescript',
    js: 'javascript',
    java: 'java',
    cpp: 'cpp',
    c: 'c',
    csharp: 'csharp',
    lua: 'lua',
  }
  return ids[lang]
}

export function resolveLspBin(
  lang: SyntaxLang,
  opts?: { env?: NodeJS.ProcessEnv; which?: (name: string) => string | null },
): { cmd: string; args: string[] } | null {
  const spec = LSP_SPECS[lang]
  const env = opts?.env ?? process.env
  const override = spec.envKey ? env[spec.envKey]?.trim() : ''
  if (override) {
    const hit = whichBin(override, opts)
    if (hit) return { cmd: hit, args: spec.args }
    return null
  }
  for (const name of spec.bins) {
    const hit = whichBin(name, opts)
    if (hit) return { cmd: hit, args: spec.args }
  }
  return null
}

export function encodeLspMessage(payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'utf8')
  return Buffer.concat([header, body])
}

export function decodeLspFrames(buffer: Buffer): { messages: unknown[]; rest: Buffer } {
  const messages: unknown[] = []
  let buf = buffer
  while (true) {
    const sep = buf.indexOf('\r\n\r\n')
    if (sep < 0) break
    const header = buf.subarray(0, sep).toString('utf8')
    const m = header.match(/Content-Length:\s*(\d+)/i)
    if (!m) {
      buf = buf.subarray(sep + 4)
      continue
    }
    const len = Number(m[1])
    const start = sep + 4
    if (buf.length < start + len) break
    const body = buf.subarray(start, start + len).toString('utf8')
    buf = buf.subarray(start + len)
    try {
      messages.push(JSON.parse(body) as unknown)
    } catch {
      /* skip malformed */
    }
  }
  return { messages, rest: Buffer.from(buf) }
}

function lspSeverity(n: unknown): DiagnosticSeverity {
  if (n === 2) return 'warning'
  if (n === 3 || n === 4) return 'note'
  return 'error'
}

export function diagnosticsFromLspPublish(
  params: {
    uri?: string
    diagnostics?: Array<{
      message?: string
      severity?: number
      source?: string
      code?: string | number
      range?: { start?: { line?: number; character?: number } }
    }>
  },
  fallbackFile: string,
  serverName: string,
): SyntaxDiagnostic[] {
  const file = params.uri ? fileFromUri(params.uri) : fallbackFile
  const out: SyntaxDiagnostic[] = []
  for (const d of params.diagnostics ?? []) {
    if (!d?.message) continue
    const line = (d.range?.start?.line ?? 0) + 1
    const column = (d.range?.start?.character ?? 0) + 1
    out.push({
      file,
      line,
      column,
      severity: lspSeverity(d.severity),
      message: d.message,
      source: d.source || serverName,
      code: d.code != null ? String(d.code) : undefined,
      backend: 'lsp',
    })
  }
  return out
}

function fileFromUri(uri: string): string {
  if (uri.startsWith('file://')) {
    try {
      return decodeURIComponent(uri.slice('file://'.length))
    } catch {
      return uri.slice('file://'.length)
    }
  }
  return uri
}

type LspWire = {
  jsonrpc?: string
  id?: number | string
  method?: string
  params?: unknown
  result?: unknown
  error?: unknown
}

export interface QueryLspInput {
  lang: SyntaxLang
  file: string
  root: string
  signal: AbortSignal
  cmd: string
  args: string[]
}

export type LspQueryFn = (input: QueryLspInput) => Promise<SyntaxDiagnostic[] | null>

const DEFAULT_LSP_TIMEOUT_MS = 8_000

export function queryLspDiagnostics(input: QueryLspInput): Promise<SyntaxDiagnostic[] | null> {
  const timeoutMs = Number(process.env.SYNTAX_LSP_TIMEOUT_MS ?? DEFAULT_LSP_TIMEOUT_MS)
  const serverName = LSP_SPECS[input.lang].bins[0] ?? 'lsp'
  let text: string
  try {
    text = readFileSync(input.file, 'utf8')
  } catch {
    return Promise.resolve(null)
  }
  const uri = pathToFileURL(input.file).href
  const rootUri = pathToFileURL(input.root).href

  return new Promise((resolve) => {
    const child = spawn(input.cmd, input.args, {
      cwd: input.root,
      env: { ...process.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      signal: input.signal,
      windowsHide: true,
    })
    let buf: Buffer = Buffer.alloc(0)
    let nextId = 1
    let settled = false
    let latest: SyntaxDiagnostic[] | null = null
    let sawUri = false
    let quietTimer: ReturnType<typeof setTimeout> | undefined
    const finish = (value: SyntaxDiagnostic[] | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (quietTimer) clearTimeout(quietTimer)
      try {
        child.stdin?.end()
      } catch {
        /* ignore */
      }
      child.kill('SIGTERM')
      resolve(value)
    }
    const timer = setTimeout(() => finish(sawUri ? (latest ?? []) : null), timeoutMs)

    const send = (payload: unknown): void => {
      try {
        child.stdin?.write(encodeLspMessage(payload))
      } catch {
        finish(null)
      }
    }

    child.on('error', (err: NodeJS.ErrnoException) => {
      finish([
        {
          file: input.file,
          line: 1,
          column: 1,
          severity: 'error',
          message: err.message,
          source: serverName,
          backend: 'lsp',
        },
      ])
    })
    child.on('close', () => {
      if (!settled) finish(sawUri ? (latest ?? []) : null)
    })
    child.stderr?.on('data', () => undefined)
    child.stdout?.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]) as Buffer
      const decoded = decodeLspFrames(buf)
      buf = decoded.rest as Buffer
      for (const raw of decoded.messages) {
        const msg = raw as LspWire
        if (msg.id != null && msg.method) {
          if (msg.method === 'workspace/configuration') {
            send({ jsonrpc: '2.0', id: msg.id, result: [{}] })
          } else if (msg.method === 'workspace/workspaceFolders') {
            send({
              jsonrpc: '2.0',
              id: msg.id,
              result: [{ uri: rootUri, name: 'workspace' }],
            })
          } else {
            send({ jsonrpc: '2.0', id: msg.id, result: null })
          }
          continue
        }
        if (msg.id === 1 && (msg.result !== undefined || msg.error !== undefined)) {
          if (msg.error) {
            finish(null)
            return
          }
          send({ jsonrpc: '2.0', method: 'initialized', params: {} })
          send({
            jsonrpc: '2.0',
            method: 'textDocument/didOpen',
            params: {
              textDocument: {
                uri,
                languageId: lspLanguageId(input.file, input.lang),
                version: 1,
                text,
              },
            },
          })
          continue
        }
        if (msg.method === 'textDocument/publishDiagnostics') {
          const params = (msg.params ?? {}) as {
            uri?: string
            diagnostics?: Array<{
              message?: string
              severity?: number
              source?: string
              code?: string | number
              range?: { start?: { line?: number; character?: number } }
            }>
          }
          if (params.uri && params.uri !== uri) continue
          sawUri = true
          latest = diagnosticsFromLspPublish(params, input.file, serverName)
          if (quietTimer) clearTimeout(quietTimer)
          quietTimer = setTimeout(() => finish(latest ?? []), 200)
        }
      }
    })

    send({
      jsonrpc: '2.0',
      id: nextId++,
      method: 'initialize',
      params: {
        processId: process.pid,
        clientInfo: { name: 'waw-code-syntax', version: '0.1' },
        rootUri,
        capabilities: {
          workspace: { workspaceFolders: true, configuration: true },
          textDocument: { publishDiagnostics: {} },
        },
        workspaceFolders: [{ uri: rootUri, name: 'workspace' }],
      },
    })
  })
}
