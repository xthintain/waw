/**
 * Pure line-range slicing, optional line numbering, and byte-budget truncation
 * for `fs::read_file`.
 *
 * Shared by the local desktop tool (`tools/desktop/fs.ts`) and the remote
 * workspace adapter (`remote/adapters.ts`), and mirrored byte-for-byte in
 * `native/waw-tools/src/tools/fs.rs` so `WAW_TOOL_RUNTIME=rust|ts|shadow` all
 * return identical JSON.
 */

export const DEFAULT_READ_RANGE_LINES = 200
export const MAX_READ_FILE_BYTES = 120_000

export interface ReadFileSliceArgs {
  startLine?: unknown
  endLine?: unknown
  lineNumbers?: unknown
}

export interface ReadFileSliceResult {
  content: string
  totalLines?: number
  startLine?: number
  endLine?: number
  truncated?: true
}

function parsePositiveInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) return undefined
  return Math.floor(value)
}

function splitLines(content: string): string[] {
  if (content.length === 0) return []
  const raw = content.split('\n')
  if (raw.length > 0 && raw[raw.length - 1] === '') raw.pop()
  return raw.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  const buf = Buffer.from(text, 'utf8')
  let end = Math.min(maxBytes, buf.length)
  // Step back across UTF-8 continuation bytes (10xxxxxx) so we never split a codepoint.
  while (end > 0 && ((buf[end] ?? 0) & 0xc0) === 0x80) end -= 1
  return buf.subarray(0, end).toString('utf8')
}

export function sliceReadFileContent(
  content: string,
  args: ReadFileSliceArgs,
  maxBytes = MAX_READ_FILE_BYTES,
): ReadFileSliceResult {
  const startLine = parsePositiveInt(args.startLine)
  const endLine = parsePositiveInt(args.endLine)
  const hasRange = startLine !== undefined || endLine !== undefined
  const wantLineNumbers = typeof args.lineNumbers === 'boolean' ? args.lineNumbers : hasRange

  if (!hasRange && !wantLineNumbers && Buffer.byteLength(content, 'utf8') <= maxBytes) {
    return { content }
  }

  const lines = splitLines(content)
  const totalLines = lines.length
  if (totalLines === 0) {
    return { content: '', totalLines: 0, startLine: 0, endLine: 0 }
  }

  const reqStart = startLine ?? 1
  const reqEnd =
    endLine !== undefined
      ? Math.max(reqStart, endLine)
      : startLine !== undefined
        ? reqStart + DEFAULT_READ_RANGE_LINES - 1
        : totalLines

  if (reqStart > totalLines) {
    return { content: '', totalLines, startLine: reqStart, endLine: totalLines }
  }

  const clampedEnd = Math.min(totalLines, reqEnd)
  const out: string[] = []
  let usedBytes = 0
  let actualEnd = reqStart - 1
  let truncated = false

  for (let lineNo = reqStart; lineNo <= clampedEnd; lineNo += 1) {
    const rawLine = lines[lineNo - 1] ?? ''
    const formatted = wantLineNumbers ? `${lineNo}: ${rawLine}` : rawLine
    const lineBytes = Buffer.byteLength(formatted, 'utf8')
    const sepBytes = out.length > 0 ? 1 : 0
    if (usedBytes + sepBytes + lineBytes > maxBytes) {
      if (out.length === 0) {
        out.push(truncateUtf8(formatted, maxBytes))
        actualEnd = lineNo
      }
      truncated = true
      break
    }
    out.push(formatted)
    usedBytes += sepBytes + lineBytes
    actualEnd = lineNo
  }

  return {
    content: out.join('\n'),
    totalLines,
    startLine: reqStart,
    endLine: actualEnd,
    ...(truncated ? { truncated: true as const } : {}),
  }
}
