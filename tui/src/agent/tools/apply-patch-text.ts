/** apply_patch 入参规范化：协议过转义 + Codex/git 两种补丁识别。TUI-local copy (must not import agent-service). */
import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { resolvePathAgainstRoots } from './resolve-path.js'
import { decodeTextFile, encodeTextFile, type DecodedTextFile } from './text-file-encoding.js'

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
  const cleaned = rel.replace(/^\.[\\/]/, '')
  if (
    !cleaned ||
    cleaned.startsWith('/') ||
    cleaned.startsWith('\\') ||
    /^[a-zA-Z]:/.test(cleaned)
  ) {
    throw new Error(`patch path escapes workspace: ${rel}`)
  }
  const fenced = resolvePathAgainstRoots(root, cleaned)
  if (!fenced.ok) throw new Error(`patch path escapes workspace: ${rel}`)
  return fenced.path
}

/** A patch write must not land through a symlink at the final path. */
function assertNotSymlink(abs: string, label: string): void {
  let stat
  try {
    stat = lstatSync(abs)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
    throw err
  }
  if (stat.isSymbolicLink()) {
    throw new Error(`patch path escapes workspace: ${label}`)
  }
}

/**
 * Read a file for patching in the encoding it can be written back in.
 *
 * A file this tool cannot round-trip (GB18030, BOM-less UTF-16, binary) is
 * refused by name: writing it back as UTF-8 would destroy it, and a hunk that
 * silently fails to match hides the reason.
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
  // Hunk context is always joined with `\n`, but a Windows working copy stores
  // CRLF. Normalize for matching and restore the file's own EOL afterwards so a
  // small edit does not rewrite every line (the diff noise this used to cause).
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const normalized = content.replace(/\r\n/g, '\n')
  const oldLines: string[] = []
  const newLines: string[] = []
  for (const rawLine of hunkBody) {
    // The patch itself may have arrived with CRLF (direct callers bypass
    // unescapePatchEscapes); a trailing `\r` would never match an LF block.
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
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
  const restoreEol = (text: string): string => (eol === '\n' ? text : text.replace(/\n/g, eol))
  if (!oldBlock) {
    if (!normalized) return restoreEol(newBlock)
    return restoreEol(
      normalized.endsWith('\n') ? normalized + newBlock : `${normalized}\n${newBlock}`,
    )
  }
  const idx = normalized.indexOf(oldBlock)
  if (idx < 0) {
    throw new Error('codex hunk context not found in file')
  }
  if (normalized.indexOf(oldBlock, idx + 1) >= 0) {
    throw new Error('codex hunk context matched more than once')
  }
  return restoreEol(normalized.slice(0, idx) + newBlock + normalized.slice(idx + oldBlock.length))
}

export interface CodexFileOp {
  kind: 'add' | 'update' | 'delete'
  path: string
  lines: string[]
}

/** File sections of a Codex patch, in order; shared with the per-file stat. */
export function parseCodexOps(text: string): CodexFileOp[] {
  const body = text
    .replace(/^\*\*\*\s*Begin Patch\s*\n?/i, '')
    .replace(/\n?\*\*\*\s*End Patch\s*$/i, '')
  const ops: CodexFileOp[] = []
  let cur: CodexFileOp | null = null
  for (const line of body.split(/\r?\n/)) {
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
      assertNotSymlink(abs, op.path)
      writeFileSync(abs, content.endsWith('\n') ? content : `${content}\n`, 'utf8')
      done.push(`added ${op.path}`)
      continue
    }
    assertNotSymlink(abs, op.path)
    const file = readTextForPatch(abs, op.path)
    let content = file.text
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
    assertNotSymlink(abs, op.path)
    writeFileSync(abs, encodeTextFile(content, file.encoding))
    done.push(`updated ${op.path}`)
  }
  return done
}

/** The I/O a patch application needs, when the files live on another host. */
export interface AsyncPatchIo {
  read(path: string): Promise<string>
  write(path: string, content: string): Promise<void>
  remove(path: string): Promise<void>
}

/**
 * The Codex-patch path, over an arbitrary I/O port.
 *
 * The sync `applyCodexPatch` reads and writes locally; a remote-bound session
 * needs exactly the same parsing and hunk semantics against the remote agent's
 * primitives. Duplicating the loop would be two patch implementations that drift,
 * so this version keeps the shared `parseCodexOps` / `applyHunk` logic and only
 * swaps the three file operations.
 */
export async function applyCodexPatchWith(
  root: string,
  text: string,
  io: AsyncPatchIo,
): Promise<string[]> {
  const ops = parseCodexOps(text)
  if (ops.length === 0) throw new Error('no valid patches in input')
  const done: string[] = []
  for (const op of ops) {
    const abs = assertInsideRoot(root, op.path)
    if (op.kind === 'delete') {
      await io.remove(abs)
      done.push(`deleted ${op.path}`)
      continue
    }
    if (op.kind === 'add') {
      const content = op.lines
        .filter((l) => l.startsWith('+') || l.startsWith(' '))
        .map((l) => l.slice(1))
        .join('\n')
      await io.write(abs, content.endsWith('\n') ? content : `${content}\n`)
      done.push(`added ${op.path}`)
      continue
    }
    let content = await io.read(abs)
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
    await io.write(abs, content)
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
