/** apply_patch 入参规范化：协议过转义 + Codex/git 两种补丁识别。 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, normalize, resolve } from 'node:path'
import { isPathInsideRoot } from '../../workspaces/resolve-execution-roots'
import { decodeTextFile, encodeTextFile, type DecodedTextFile } from './text-file-encoding'

export function looksLikeCodexPatch(text: string): boolean {
  return /^\*\*\*\s*Begin Patch/m.test(text) || /^\*\*\*\s+(Add|Update|Delete) File:/m.test(text)
}

export function looksLikeUnifiedDiff(text: string): boolean {
  return /^(diff --git |--- |\+\+\+ )/m.test(text)
}

/**
 * 模型常把 JSON 字符串里的换行写成两个字符 `\n`。
 * 正确 JSON.parse 后应是真换行；若仍是字面量 `\n` 且没有真换行（或文件头被粘在一行），在这里拆开。
 * 已是合法多行补丁则不动，避免把源码里的 `\\n` 字面量拆坏。
 */
export function unescapePatchEscapes(raw: string): string {
  let s = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  s = s.replace(/^```(?:diff|patch)?\s*\n([\s\S]*?)\n```\s*$/m, '$1')
  s = s
    .split('\n')
    .filter((line) => line.trim() !== '--allow-empty' && line.trim() !== '--allow_empty')
    .join('\n')
  const hasRealNl = s.includes('\n')
  const gluedHeaders = /\\n(?:--- |\+\+\+ |@@ |\*\*\* )/.test(s) || /--- [^\n]*\\n\+\+\+ /.test(s)
  if (
    /\\n/.test(s) &&
    (!hasRealNl || gluedHeaders || (!looksLikeUnifiedDiff(s) && !looksLikeCodexPatch(s)))
  ) {
    s = s.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\r/g, '')
  }
  return s.replace(/\r\n/g, '\n')
}

function assertInsideRoot(root: string, rel: string): string {
  const cleaned = rel.replace(/^\/+/, '').replace(/^\.\//, '')
  if (isAbsolute(cleaned) || cleaned.split(/[/\\]/).includes('..')) {
    throw new Error(`patch path escapes workspace: ${rel}`)
  }
  const abs = resolve(root, normalize(cleaned))
  const base = resolve(root)
  // `base + '/'` 前缀在 win32 恒假（分隔符是 `\`）；交给 path.relative 判定，
  // 同时获得 win32 的大小写不敏感语义。
  if (!isPathInsideRoot(base, abs)) {
    throw new Error(`patch path escapes workspace: ${rel}`)
  }
  return abs
}

/**
 * 按出现次数取主导行尾：只要文件里出现一个 CRLF 就认定整份 CRLF，
 * 会把 LF 主体、个别 CRLF 的混合文件整文件改行尾（git diff 全文件）。
 * 混合行尾按多数的行尾写回，少数派行尾被归一，但不会波及多数行。
 */
function detectDominantEol(raw: string): '\r\n' | '\n' {
  let crlf = 0
  let lf = 0
  for (let i = 0; i < raw.length; i++) {
    if (raw.charCodeAt(i) !== 10) continue
    if (i > 0 && raw.charCodeAt(i - 1) === 13) crlf++
    else lf++
  }
  return crlf > lf ? '\r\n' : '\n'
}

/**
 * 按「能原样写回」的编码读文件。GB18030 / 无 BOM 的 UTF-16 / 二进制一律拒绝，
 * 并带上补丁里的路径：以 UTF-8 写回会毁掉整份文件，静默匹配失败又看不出原因。
 */
function readTextForPatch(abs: string, label: string): DecodedTextFile {
  try {
    return decodeTextFile(readFileSync(abs))
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    throw new Error(`${label}: ${reason}`)
  }
}

function applyHunk(content: string, hunkBody: string[]): string {
  const oldLines: string[] = []
  const newLines: string[] = []
  for (const line of hunkBody) {
    if (line.startsWith('+')) newLines.push(line.slice(1))
    else if (line.startsWith('-')) oldLines.push(line.slice(1))
    else if (line.startsWith('\\')) continue
    else {
      const ctx = line.startsWith(' ') ? line.slice(1) : line
      oldLines.push(ctx)
      newLines.push(ctx)
    }
  }
  const oldBlock = oldLines.join('\n')
  const newBlock = newLines.join('\n')
  if (!oldBlock) {
    if (!content) return newBlock
    return content.endsWith('\n') ? content + newBlock : `${content}\n${newBlock}`
  }
  const idx = content.indexOf(oldBlock)
  if (idx < 0) {
    throw new Error('codex hunk context not found in file')
  }
  if (content.indexOf(oldBlock, idx + 1) >= 0) {
    throw new Error('codex hunk context matched more than once')
  }
  return content.slice(0, idx) + newBlock + content.slice(idx + oldBlock.length)
}

interface CodexFileOp {
  kind: 'add' | 'update' | 'delete'
  path: string
  lines: string[]
}

function parseCodexOps(text: string): CodexFileOp[] {
  const body = text
    .replace(/^\*\*\*\s*Begin Patch\s*\n?/i, '')
    .replace(/\n?\*\*\*\s*End Patch\s*$/i, '')
  const ops: CodexFileOp[] = []
  let cur: CodexFileOp | null = null
  for (const line of body.split('\n')) {
    const add = /^\*\*\*\s+Add File:\s+(.+)$/.exec(line)
    const upd = /^\*\*\*\s+Update File:\s+(.+)$/.exec(line)
    const del = /^\*\*\*\s+Delete File:\s+(.+)$/.exec(line)
    if (add || upd || del) {
      if (cur) ops.push(cur)
      cur = {
        kind: add ? 'add' : upd ? 'update' : 'delete',
        path: (add?.[1] ?? upd?.[1] ?? del?.[1] ?? '').trim(),
        lines: [],
      }
      continue
    }
    if (cur) cur.lines.push(line)
  }
  if (cur) ops.push(cur)
  return ops
}

export function applyCodexPatch(root: string, text: string): string[] {
  const ops = parseCodexOps(text)
  if (ops.length === 0) throw new Error('no valid patches in input')
  const done: string[] = []
  for (const op of ops) {
    const abs = assertInsideRoot(root, op.path)
    if (op.kind === 'delete') {
      rmSync(abs, { force: true })
      done.push(`deleted ${op.path}`)
      continue
    }
    if (op.kind === 'add') {
      const content = op.lines
        .filter((l) => l.startsWith('+') || l.startsWith(' '))
        .map((l) => l.slice(1))
        .join('\n')
      mkdirSync(dirname(abs), { recursive: true })
      writeFileSync(abs, content.endsWith('\n') ? content : `${content}\n`, 'utf8')
      done.push(`added ${op.path}`)
      continue
    }
    const file = readTextForPatch(abs, op.path)
    // hunk 上下文用 LF 拼接匹配；含 CRLF 的工作副本先规范化，写回时按主导行尾还原，
    // 否则多行 hunk 永远 indexOf 不到。不能「出现一次 CRLF 就整份 CRLF」——
    // 那会把 LF 主体的混合行尾文件一次单行补丁改成整文件 CRLF。
    const eol = detectDominantEol(file.text)
    let content = file.text.replace(/\r\n/g, '\n')
    const hunks: string[][] = []
    let buf: string[] = []
    for (const line of op.lines) {
      if (line.startsWith('@@')) {
        if (buf.length) hunks.push(buf)
        buf = []
        continue
      }
      buf.push(line)
    }
    if (buf.length) hunks.push(buf)
    if (hunks.length === 0) hunks.push(op.lines)
    for (const h of hunks) {
      if (h.every((l) => !l.trim())) continue
      content = applyHunk(content, h)
    }
    writeFileSync(
      abs,
      encodeTextFile(eol === '\r\n' ? content.replace(/\n/g, '\r\n') : content, file.encoding),
    )
    done.push(`updated ${op.path}`)
  }
  return done
}

export function sanitizeApplyPatchArgs(args: unknown): unknown {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args
  const record = { ...(args as Record<string, unknown>) }
  delete record['allow-empty']
  delete record.allow_empty
  delete record.allowEmpty
  const patch = record.patch ?? record.diff
  if (typeof patch !== 'string') return record
  const next = unescapePatchEscapes(patch)
  record.patch = next
  if ('diff' in record && record.diff === patch) delete record.diff
  return record
}
