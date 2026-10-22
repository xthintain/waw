/** 把 ui::present 参数收成 PendingHitl；工作区文件读入预览缓存。 */
import { statSync } from 'node:fs'
import { basename, extname, relative } from 'node:path'
import { createHash } from 'node:crypto'
import type {
  PendingHitl,
  PresentItem,
  PresentItemKind,
  PresentLayout,
  PresentSelectMode,
} from '@desktop/shared-types'
import { resolvePathAgainstRoots } from '@desktop/workspace/resolve-execution-roots'
import { presentArtifactStore } from './present-artifact.store'
import { logPresentAudit } from './present-audit'

export const MAX_PRESENT_ITEMS = 18
export const MAX_FILE_BYTES = 8 * 1024 * 1024
export const MAX_INLINE_CHARS = 80_000
export const MAX_PRESENT_CSS_CHARS = 24_000
export const MAX_PRESENT_HTML_CHARS = 48_000
const MAX_DATA_URL_BYTES = 1.5 * 1024 * 1024

const IMAGE_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
}

const DATA_URL_OK = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

export interface PresentHitlCtx {
  callId: string
  userId?: string
  sessionId?: string
  requestId?: string
  sandboxRoot?: string
  writableRoots?: string[]
  remoteTargetId?: string
}

function asKind(raw: unknown): PresentItemKind | undefined {
  if (
    raw === 'image' ||
    raw === 'file' ||
    raw === 'mermaid' ||
    raw === 'markdown' ||
    raw === 'text' ||
    raw === 'html'
  ) {
    return raw
  }
  return undefined
}

function asLayout(raw: unknown, itemCount: number): PresentLayout {
  if (raw === 'nine' || raw === 'grid' || raw === 'list' || raw === 'row' || raw === 'custom')
    return raw
  return itemCount <= 9 ? 'nine' : 'grid'
}

function asMode(raw: unknown): PresentSelectMode {
  if (raw === 'pick_many' || raw === 'confirm') return raw
  return 'pick_one'
}

function workspaceRel(primary: string, abs: string): string {
  const r = relative(primary, abs)
  return !r || r.startsWith('..') ? basename(abs) : r
}

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

function str(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const t = v.trim()
  return t ? t : undefined
}

function mimeFromPath(path: string): string {
  const ext = extname(path).toLowerCase()
  return IMAGE_EXT[ext] ?? 'application/octet-stream'
}

function parseDataUrl(raw: string): { mime: string; body: Buffer } | { error: string } {
  const m = /^data:([^;,]+);base64,(.+)$/is.exec(raw.trim())
  if (!m) return { error: 'dataUrl 须为 data:<mime>;base64,...' }
  const mime = m[1]!.toLowerCase()
  if (!DATA_URL_OK.has(mime)) return { error: `不支持的 dataUrl mime: ${mime}` }
  let body: Buffer
  try {
    body = Buffer.from(m[2]!, 'base64')
  } catch {
    return { error: 'dataUrl base64 无效' }
  }
  if (body.length > MAX_DATA_URL_BYTES) {
    return { error: `dataUrl 超过 ${MAX_DATA_URL_BYTES} bytes` }
  }
  return { mime, body }
}

function httpsUrl(raw: string): string | undefined {
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:') return undefined
    return u.toString()
  } catch {
    return undefined
  }
}

function previewPath(callId: string, itemId: string): string {
  return `/api/present/${encodeURIComponent(callId)}/${encodeURIComponent(itemId)}`
}

export function buildPresentHitl(
  args: Record<string, unknown>,
  ctx: PresentHitlCtx,
): { ok: true; hitl: PendingHitl } | { ok: false; error: string } {
  const rawItems = args.items
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { ok: false, error: 'items 不能为空' }
  }
  if (rawItems.length > MAX_PRESENT_ITEMS) {
    return { ok: false, error: `items 最多 ${MAX_PRESENT_ITEMS} 项` }
  }
  if (ctx.remoteTargetId?.trim()) {
    const needsFile = rawItems.some((it) => {
      if (!it || typeof it !== 'object') return false
      const o = it as Record<string, unknown>
      return Boolean(str(o.path)) && (o.kind === 'image' || o.kind === 'file')
    })
    if (needsFile) {
      return {
        ok: false,
        error:
          '远程会话不能用 path 展示本机文件；请用 mermaid/markdown/text，或 https url / dataUrl',
      }
    }
  }

  const mode = asMode(args.mode)
  const allowSkip = args.allowSkip === true
  const prompt = str(args.prompt) ?? '请查看并选择'
  const primary = ctx.sandboxRoot?.trim() || process.cwd()
  const roots = ctx.writableRoots && ctx.writableRoots.length > 0 ? ctx.writableRoots : [primary]
  const userId = ctx.userId?.trim() || ''
  const usedIds = new Set<string>()
  const items: PresentItem[] = []

  for (let i = 0; i < rawItems.length; i++) {
    const raw = rawItems[i]
    if (!raw || typeof raw !== 'object') {
      return { ok: false, error: `items[${i}] 无效` }
    }
    const o = raw as Record<string, unknown>
    const kind = asKind(o.kind)
    if (!kind) return { ok: false, error: `items[${i}].kind 无效` }
    let id = str(o.id) ?? `i${i + 1}`
    if (usedIds.has(id)) id = `${id}_${i + 1}`
    usedIds.add(id)

    const title = str(o.title)
    const caption = str(o.caption)
    const item: PresentItem = { id, kind, title, caption }

    if (kind === 'mermaid') {
      const src = str(o.mermaid) ?? str(o.text)
      if (!src) return { ok: false, error: `items[${i}] mermaid 为空` }
      if (src.length > MAX_INLINE_CHARS) return { ok: false, error: `items[${i}] mermaid 过长` }
      item.mermaid = src
      item.provenance = { origin: 'inline', size: src.length }
      items.push(item)
      continue
    }
    if (kind === 'markdown') {
      const src = str(o.markdown) ?? str(o.text)
      if (!src) return { ok: false, error: `items[${i}] markdown 为空` }
      if (src.length > MAX_INLINE_CHARS) return { ok: false, error: `items[${i}] markdown 过长` }
      item.markdown = src
      item.provenance = { origin: 'inline', size: src.length }
      items.push(item)
      continue
    }
    if (kind === 'text') {
      const src = str(o.text)
      if (!src) return { ok: false, error: `items[${i}] text 为空` }
      if (src.length > MAX_INLINE_CHARS) return { ok: false, error: `items[${i}] text 过长` }
      item.text = src
      item.provenance = { origin: 'inline', size: src.length }
      items.push(item)
      continue
    }
    if (kind === 'html') {
      const src = str(o.html) ?? str(o.text)
      if (!src) return { ok: false, error: `items[${i}] html 为空` }
      if (src.length > MAX_PRESENT_HTML_CHARS) return { ok: false, error: `items[${i}] html 过长` }
      item.html = src
      item.provenance = { origin: 'inline', size: src.length }
      items.push(item)
      continue
    }

    const dataUrl = str(o.dataUrl)
    const url = str(o.url)
    const path = str(o.path)

    if (kind === 'image' && url && !path && !dataUrl) {
      const href = httpsUrl(url)
      if (!href) return { ok: false, error: `items[${i}].url 仅支持 https` }
      item.previewUrl = href
      item.provenance = { origin: 'https', url: href }
      items.push(item)
      continue
    }

    if (dataUrl) {
      if (!userId) return { ok: false, error: '无法缓存 dataUrl（缺 userId）' }
      const parsed = parseDataUrl(dataUrl)
      if ('error' in parsed) return { ok: false, error: `items[${i}]: ${parsed.error}` }
      const digest = sha256Hex(parsed.body)
      const put = presentArtifactStore.put(ctx.callId, id, {
        userId,
        mime: parsed.mime,
        filename: str(o.filename) ?? `${id}.bin`,
        roots: [...roots],
        sessionId: ctx.sessionId,
        requestId: ctx.requestId,
        itemKind: kind,
        origin: 'data_url',
        contentSha256: digest,
        source: 'bytes',
        body: parsed.body,
      })
      if (!put.ok) return put
      item.mime = parsed.mime
      item.size = parsed.body.length
      item.filename = str(o.filename)
      item.previewUrl = previewPath(ctx.callId, id)
      item.provenance = { origin: 'data_url', contentSha256: digest, size: parsed.body.length }
      items.push(item)
      continue
    }

    if (!path) return { ok: false, error: `items[${i}] 需要 path、https url 或 dataUrl` }
    const resolved = resolvePathAgainstRoots(roots, primary, path)
    if (!resolved.ok) return { ok: false, error: `items[${i}]: ${resolved.error}` }
    let st: ReturnType<typeof statSync>
    try {
      st = statSync(resolved.path)
    } catch (err) {
      return {
        ok: false,
        error: `items[${i}] 无法读取: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
    if (!st.isFile()) return { ok: false, error: `items[${i}] 不是文件` }
    if (st.size > MAX_FILE_BYTES) {
      return { ok: false, error: `items[${i}] 超过 ${MAX_FILE_BYTES} bytes` }
    }
    if (!userId) return { ok: false, error: '无法展示工作区文件（缺 userId）' }
    const mime = mimeFromPath(resolved.path)
    if (kind === 'image' && !mime.startsWith('image/')) {
      item.kind = 'file'
    }
    const filename = str(o.filename) ?? basename(resolved.path)
    const relPath = workspaceRel(primary, resolved.path)
    const put = presentArtifactStore.put(ctx.callId, id, {
      userId,
      mime: item.kind === 'image' ? mime : mimeFromPath(resolved.path),
      filename,
      roots: [...roots],
      sessionId: ctx.sessionId,
      requestId: ctx.requestId,
      itemKind: item.kind,
      origin: 'workspace',
      relPath,
      source: 'path',
      absPath: resolved.path,
      size: st.size,
    })
    if (!put.ok) return put
    item.mime = mime
    item.size = st.size
    item.filename = filename
    item.previewUrl = previewPath(ctx.callId, id)
    item.provenance = { origin: 'workspace', relPath, size: st.size }
    items.push(item)
  }

  const css = str(args.css)
  if (css && css.length > MAX_PRESENT_CSS_CHARS) return { ok: false, error: 'css 过长' }
  const html = str(args.html)
  if (html && html.length > MAX_PRESENT_HTML_CHARS) return { ok: false, error: 'html 过长' }
  const layout = asLayout(args.layout, items.length)

  logPresentAudit('present.indexed', {
    callId: ctx.callId,
    requestId: ctx.requestId,
    sessionId: ctx.sessionId,
    userId: ctx.userId,
    layout,
    mode,
    items: items.map((i) => {
      const art = userId ? presentArtifactStore.get(userId, ctx.callId, i.id) : undefined
      return {
        itemId: i.id,
        itemKind: i.kind,
        origin: i.provenance?.origin,
        relPath: i.provenance?.relPath,
        absPath: art?.source === 'path' ? art.absPath : undefined,
        url: i.provenance?.url,
        contentSha256: i.provenance?.contentSha256,
        mime: i.mime,
        filename: i.filename,
        size: i.size ?? i.provenance?.size,
        title: i.title,
      }
    }),
  })
  return {
    ok: true,
    hitl: {
      callId: ctx.callId,
      prompt,
      kind: 'present',
      present: { mode, allowSkip, items, layout, css, html },
    },
  }
}
