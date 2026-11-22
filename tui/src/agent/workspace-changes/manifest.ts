/**
 * A directory tree as the snapshot sees it: one entry per file, with the size
 * and modification stamp that tell a later capture what changed, and — for the
 * files this run is most likely to edit — the line count the delta needs.
 *
 * The line count is the expensive half (it reads the file), so it is BOUNDED:
 * the most recently modified text-sized files up to a byte budget. A file
 * outside the budget still shows up when it changes; its row then says the
 * count is unknown rather than inventing one.
 */
import { opendir, readFile, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type { FileEditDelta } from '../file-edit-ledger.js'
import { rowFor } from './rows.js'

export interface FileState {
  size: number
  mtimeMs: number
  /** Null when this file was not measured for lines at capture time. */
  lines: number | null
}

export type Manifest = Map<string, FileState>

export interface CaptureLimits {
  maxFiles: number
  maxLineFiles: number
  maxLineFileBytes: number
  maxLineTotalBytes: number
  /** Wall-clock budget for one capture; null means the capture is unusable. */
  budgetMs: number
}

export const DEFAULT_LIMITS: CaptureLimits = {
  maxFiles: 100_000,
  maxLineFiles: 1_500,
  maxLineFileBytes: 2 << 20,
  maxLineTotalBytes: 64 << 20,
  budgetMs: 10_000,
}

/**
 * Directories a non-git workspace scan never descends into.
 *
 * A git workspace does not need this list: `git ls-files` already answers with
 * exactly the files the project considers its own.
 */
export const DEFAULT_IGNORED_DIRS: ReadonlySet<string> = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  'target',
  'dist',
  'build',
  'coverage',
  '.waw',
  '.bdynd',
  '.codemap',
])

/**
 * Logical lines in a text file, the same answer `git diff --numstat` gives for
 * a whole file: newline-separated lines, and a non-empty last line without a
 * trailing newline still counts. (The per-call counter's `split(/\r?\n/)`
 * counts a trailing newline as one extra empty line; snapshot rows are where
 * the number comes from when a snapshot is available, so git's answer — the
 * one that a diff also shows — wins here.)
 */
export function countLinesOf(text: string): number {
  if (text.length === 0) return 0
  const newlines = text.split('\n').length - 1
  return text.endsWith('\n') ? newlines : newlines + 1
}

/** `text` when the content is textual, null for binaries (a NUL byte). */
export function lineCountOfBuffer(buffer: Buffer): number | null {
  if (buffer.includes(0)) return null
  return countLinesOf(buffer.toString('utf8'))
}

interface WalkResult {
  files: Array<{ path: string; abs: string; size: number; mtimeMs: number }>
  truncated: boolean
}

async function walk(
  root: string,
  limits: CaptureLimits,
  deadline: number,
  signal: AbortSignal | undefined,
  ignored: ReadonlySet<string> | null,
): Promise<WalkResult> {
  const files: WalkResult['files'] = []
  let truncated = false
  const stack: string[] = [root]

  while (stack.length > 0) {
    if (files.length >= limits.maxFiles) {
      truncated = true
      break
    }
    if (Date.now() > deadline) {
      truncated = true
      break
    }
    if (signal?.aborted) throw new Error('workspace snapshot aborted')
    const dir = stack.pop()!
    let handle
    try {
      handle = await opendir(dir)
    } catch {
      continue
    }
    for await (const entry of handle) {
      const abs = join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (ignored?.has(entry.name)) continue
        stack.push(abs)
        continue
      }
      if (!entry.isFile()) continue
      let info
      try {
        info = await stat(abs)
      } catch {
        continue
      }
      files.push({
        path: relative(root, abs).split(sep).join('/'),
        abs,
        size: info.size,
        mtimeMs: info.mtimeMs,
      })
      if (files.length >= limits.maxFiles) {
        truncated = true
        break
      }
    }
  }

  return { files, truncated }
}

/**
 * Capture a local directory. `files` may be supplied by a caller that already
 * knows the file set (a git workspace listing the files git owns).
 */
export async function captureLocalManifest(
  root: string,
  options: {
    limits?: Partial<CaptureLimits>
    signal?: AbortSignal
    ignored?: ReadonlySet<string> | null
    files?: WalkResult['files']
    truncated?: boolean
  } = {},
): Promise<Manifest> {
  const limits = { ...DEFAULT_LIMITS, ...options.limits }
  const deadline = Date.now() + limits.budgetMs
  const walked = options.files
    ? { files: options.files, truncated: options.truncated === true }
    : await walk(root, limits, deadline, options.signal, options.ignored ?? DEFAULT_IGNORED_DIRS)
  if (walked.truncated) throw new Error('workspace snapshot exceeded its file budget')

  const manifest: Manifest = new Map()
  for (const file of walked.files) {
    manifest.set(file.path, { size: file.size, mtimeMs: file.mtimeMs, lines: null })
  }

  // Most recently modified first: an agent's next edit usually lands on a file
  // it or the user just touched.
  const eligible = walked.files
    .filter((file) => file.size <= limits.maxLineFileBytes && file.size > 0)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, limits.maxLineFiles)
  let bytes = 0
  for (const file of eligible) {
    if (bytes + file.size > limits.maxLineTotalBytes) break
    if (options.signal?.aborted) break
    let buffer: Buffer
    try {
      buffer = await readFile(file.abs)
    } catch {
      continue
    }
    bytes += buffer.byteLength
    const state = manifest.get(file.path)
    if (state) state.lines = lineCountOfBuffer(buffer)
  }

  return manifest
}

/** Rows for the files that differ between two captures. */
export function diffManifests(before: Manifest, after: Manifest): FileEditDelta[] {
  const rows: FileEditDelta[] = []
  for (const [path, now] of after) {
    const then = before.get(path)
    if (!then) {
      rows.push(rowFor(path, 'missing', now.lines === null ? 'unknown' : { lines: now.lines })!)
      continue
    }
    if (then.size === now.size && then.mtimeMs === now.mtimeMs) continue
    if (then.lines === null || now.lines === null) {
      rows.push(rowFor(path, 'unknown', 'unknown')!)
      continue
    }
    rows.push(rowFor(path, { lines: then.lines }, { lines: now.lines })!)
  }
  for (const [path, then] of before) {
    if (after.has(path)) continue
    rows.push(rowFor(path, then.lines === null ? 'unknown' : { lines: then.lines }, 'missing')!)
  }
  return rows
}
