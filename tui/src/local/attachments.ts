// local/attachments.ts — the attachment store under configDir/attachments.
//
// The web agent keeps uploads in `data/uploads` behind `/api/uploads/*`, with a
// SHA-256 content hash so re-uploading the same file is a no-op ("秒传"). The
// TUI host is a single local process with no object storage, so the same policy
// is kept and only the backend differs: bytes live in a content-addressed file
// next to an index, and the id IS the hash.
//
// Why content-addressed: dedupe is then a property of the filesystem rather
// than a table to keep in sync, and the same bytes can never be stored twice.
import { createHash } from 'node:crypto'
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { renameWithRetry } from './atomic-rename.js'

/**
 * Upload policy, mirroring `UPLOAD_POLICY` in `@waw/shared-types`.
 *
 * Kept as a local copy rather than importing shared-types at run time: the TUI
 * ships as a standalone CLI with only `@waw/llm-compat` as a WAW dependency, so
 * a runtime import would make the package uninstallable outside the monorepo.
 * The types are checked against shared-types in the parity test instead.
 */
export const ATTACHMENT_POLICY = {
  /** Single-file ceiling; matches the web upload policy. */
  maxFileBytes: 50 * 1024 * 1024,
  allowedMime: [
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp',
    'application/pdf',
    'text/plain',
    'text/markdown',
    'text/csv',
    'application/json',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ],
} as const

/** One stored file, as the index remembers it. */
export interface StoredAttachment {
  /** SHA-256 hex — also the content hash and the blob's file name. */
  id: string
  filename: string
  contentType: string
  size: number
  contentHash: string
  /** Absolute local path, handed to the model so it can read the file itself. */
  path: string
  createdAt: number
}

export type AttachmentErrorCode = 'too_large' | 'bad_type' | 'bad_name' | 'missing'

export class AttachmentError extends Error {
  constructor(
    readonly code: AttachmentErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'AttachmentError'
  }
}

export interface SaveAttachmentInput {
  filename: string
  contentType?: string
  data: Buffer
}

const EXT_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.log': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  // Source and config files are the main thing a coding agent is handed. The
  // browser often knows no type for them (WebKitGTK reports none at all, and
  // Chromium calls `.ts` "video/mp2t"), so map the common ones explicitly
  // rather than depending on the client's guess.
  '.ts': 'text/plain',
  '.tsx': 'text/plain',
  '.mts': 'text/plain',
  '.cts': 'text/plain',
  '.js': 'text/plain',
  '.jsx': 'text/plain',
  '.mjs': 'text/plain',
  '.cjs': 'text/plain',
  '.py': 'text/plain',
  '.rb': 'text/plain',
  '.go': 'text/plain',
  '.rs': 'text/plain',
  '.java': 'text/plain',
  '.kt': 'text/plain',
  '.c': 'text/plain',
  '.h': 'text/plain',
  '.cpp': 'text/plain',
  '.hpp': 'text/plain',
  '.cs': 'text/plain',
  '.php': 'text/plain',
  '.swift': 'text/plain',
  '.lua': 'text/plain',
  '.sh': 'text/plain',
  '.bash': 'text/plain',
  '.zsh': 'text/plain',
  '.ps1': 'text/plain',
  '.bat': 'text/plain',
  '.sql': 'text/plain',
  '.yaml': 'text/plain',
  '.yml': 'text/plain',
  '.toml': 'text/plain',
  '.ini': 'text/plain',
  '.cfg': 'text/plain',
  '.conf': 'text/plain',
  '.xml': 'text/plain',
  '.html': 'text/plain',
  '.htm': 'text/plain',
  '.css': 'text/plain',
  '.scss': 'text/plain',
  '.less': 'text/plain',
  '.vue': 'text/plain',
  '.svelte': 'text/plain',
  '.tex': 'text/plain',
  '.gradle': 'text/plain',
  '.properties': 'text/plain',
  '.env': 'text/plain',
  '.gitignore': 'text/plain',
  '.dockerignore': 'text/plain',
}

/**
 * Declared types that say nothing about the bytes.
 *
 * `application/octet-stream` is the client giving up, and `video/mp2t` is
 * Chromium's famous guess for a `.ts` source file. In both cases the extension
 * is the better signal; an explicit type such as `image/png` still wins.
 */
const UNRELIABLE_DECLARED = new Set(['application/octet-stream', 'video/mp2t'])

/** A name safe to keep (and to show): no path, no control characters, bounded. */
export function safeFilename(raw: string, fallback = 'attachment'): string {
  const base = basename(raw.replace(/\\/g, '/'))
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  const bounded = cleaned.length > 200 ? cleaned.slice(0, 200) : cleaned
  return bounded || fallback
}

/** The declared type, or one inferred from the extension. Never empty. */
export function resolveContentType(contentType: string | undefined, filename: string): string {
  const declared = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  const byExt = EXT_MIME[extname(filename).toLowerCase()]
  if (declared && !UNRELIABLE_DECLARED.has(declared)) return declared
  return byExt ?? 'application/octet-stream'
}

/**
 * Does this look like text a person wrote?
 *
 * The last line of defence for a file whose name tells us nothing: a README
 * without an extension, a config with a project-specific suffix. NUL bytes and
 * a high share of control characters are what separate binaries from source;
 * checking only the head keeps a 50 MB upload cheap.
 */
function looksLikeText(data: Buffer): boolean {
  const sample = data.subarray(0, 8 * 1024)
  if (sample.length === 0) return true
  let control = 0
  for (const byte of sample) {
    if (byte === 0) return false
    if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d && byte !== 0x0c) control++
  }
  return control / sample.length < 0.02
}

export function isAllowedMime(contentType: string): boolean {
  return (ATTACHMENT_POLICY.allowedMime as readonly string[]).includes(contentType)
}

export function attachmentsDir(configDir: string): string {
  return join(configDir, 'attachments')
}

function blobsDir(configDir: string): string {
  return join(attachmentsDir(configDir), 'blobs')
}

function indexPath(configDir: string): string {
  return join(attachmentsDir(configDir), 'index.json')
}

/** A stored id is a SHA-256 hex digest and nothing else — no path tricks. */
export function isAttachmentId(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value)
}

/**
 * Serialise index writes.
 *
 * Two files uploaded at once would otherwise both read the old index and the
 * second write would drop the first entry. The host is one process, so a
 * promise chain per directory is enough — no lock files.
 */
const indexChain = new Map<string, Promise<unknown>>()

function withIndexLock<T>(configDir: string, work: () => Promise<T>): Promise<T> {
  const key = indexPath(configDir)
  const prev = indexChain.get(key) ?? Promise.resolve()
  const next = prev.then(work, work)
  // Keep the chain alive after a failure, but do not let it hold the result.
  indexChain.set(
    key,
    next.then(
      () => undefined,
      () => undefined,
    ),
  )
  return next
}

async function readIndex(configDir: string): Promise<StoredAttachment[]> {
  try {
    const raw = await readFile(indexPath(configDir), 'utf8')
    const parsed = JSON.parse(raw) as { items?: unknown }
    if (!Array.isArray(parsed.items)) return []
    return parsed.items.filter((item): item is StoredAttachment => {
      if (!item || typeof item !== 'object') return false
      const row = item as Partial<StoredAttachment>
      return (
        typeof row.id === 'string' &&
        isAttachmentId(row.id) &&
        typeof row.filename === 'string' &&
        typeof row.contentType === 'string' &&
        typeof row.size === 'number' &&
        typeof row.contentHash === 'string' &&
        typeof row.path === 'string' &&
        typeof row.createdAt === 'number'
      )
    })
  } catch {
    return []
  }
}

async function writeIndex(configDir: string, items: StoredAttachment[]): Promise<void> {
  const dir = attachmentsDir(configDir)
  await mkdir(dir, { recursive: true })
  const target = indexPath(configDir)
  const tmp = `${target}.${process.pid}.tmp`
  await writeFile(tmp, `${JSON.stringify({ version: 1, items }, null, 2)}\n`, 'utf8')
  await renameWithRetry(tmp, target)
}

/**
 * Store one upload.
 *
 * Same bytes → the existing entry, flagged `deduped`, exactly like the web
 * upload's "秒传" path. The blob name is the hash, so the second write would be
 * byte-identical anyway; the flag is what tells the caller no bytes moved.
 */
export async function saveAttachment(
  configDir: string,
  input: SaveAttachmentInput,
): Promise<{ attachment: StoredAttachment; deduped: boolean }> {
  const filename = safeFilename(input.filename)
  if (!filename) throw new AttachmentError('bad_name', 'filename required')
  let contentType = resolveContentType(input.contentType, filename)
  if (!isAllowedMime(contentType)) {
    // Unknown name + no declared type is the normal case for a source file.
    // The bytes are local and only their path reaches the model, so text-like
    // content is safe to keep even when the extension is unfamiliar; a real
    // binary (NUL bytes) is still refused.
    if (contentType === 'application/octet-stream' && looksLikeText(input.data)) {
      contentType = 'text/plain'
    } else {
      throw new AttachmentError('bad_type', `unsupported file type: ${filename} (${contentType})`)
    }
  }
  if (input.data.length > ATTACHMENT_POLICY.maxFileBytes) {
    throw new AttachmentError('too_large', `file exceeds ${ATTACHMENT_POLICY.maxFileBytes} bytes`)
  }

  const contentHash = createHash('sha256').update(input.data).digest('hex')
  return withIndexLock(configDir, async () => {
    const items = await readIndex(configDir)
    const existing = items.find((item) => item.contentHash === contentHash)
    if (existing) return { attachment: existing, deduped: true }

    const dir = blobsDir(configDir)
    await mkdir(dir, { recursive: true })
    const path = join(dir, contentHash)
    await writeFile(path, input.data)
    const attachment: StoredAttachment = {
      id: contentHash,
      filename,
      contentType,
      size: input.data.length,
      contentHash,
      path,
      createdAt: Date.now(),
    }
    await writeIndex(configDir, [...items, attachment])
    return { attachment, deduped: false }
  })
}

/** Look one up by id. Unknown ids and dangling blobs both read as missing. */
export async function loadAttachment(
  configDir: string,
  id: string,
): Promise<StoredAttachment | null> {
  if (!isAttachmentId(id)) return null
  const items = await readIndex(configDir)
  const found = items.find((item) => item.id === id)
  if (!found) return null
  try {
    const info = await stat(found.path)
    if (!info.isFile()) return null
  } catch {
    // The blob was removed outside the index; treat it as gone rather than
    // handing the model a path that does not exist.
    await withIndexLock(configDir, async () => {
      const current = await readIndex(configDir)
      await writeIndex(
        configDir,
        current.filter((item) => item.id !== id),
      )
    }).catch(() => undefined)
    return null
  }
  return found
}

/** Resolve a batch in order, dropping ids that are gone (the run still proceeds). */
export async function resolveAttachments(
  configDir: string,
  ids: readonly string[] | undefined,
): Promise<StoredAttachment[]> {
  if (!ids?.length) return []
  const seen = new Set<string>()
  const out: StoredAttachment[] = []
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    const found = await loadAttachment(configDir, id)
    if (found) out.push(found)
  }
  return out
}

export async function listAttachments(configDir: string): Promise<StoredAttachment[]> {
  return readIndex(configDir)
}

export async function readAttachmentBytes(configDir: string, id: string): Promise<Buffer | null> {
  const found = await loadAttachment(configDir, id)
  if (!found) return null
  try {
    return await readFile(found.path)
  } catch {
    return null
  }
}

/** Drop one attachment. Missing is success, as with the session store. */
export async function deleteAttachment(configDir: string, id: string): Promise<void> {
  if (!isAttachmentId(id)) return
  await withIndexLock(configDir, async () => {
    const items = await readIndex(configDir)
    const found = items.find((item) => item.id === id)
    if (!found) return
    await writeIndex(
      configDir,
      items.filter((item) => item.id !== id),
    )
    await unlink(found.path).catch(() => undefined)
  })
}
