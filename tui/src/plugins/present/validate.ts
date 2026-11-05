/**
 * `ui::present` argument collection — the TUI port of web `buildPresentHitl`
 * (`services/agent-service/.../present-hitl.ts`).
 *
 * Web validates every argument before parking a run: item count, inline size
 * caps, https-only urls, a dataUrl mime/size whitelist, and for workspace paths
 * a fence + stat + byte cap. The TUI tool keeps the SAME contract so a model
 * cannot learn one shape on web and a laxer one here. Differences are only
 * where the two runtimes genuinely differ: there is no artifact store or
 * upload library on this side, so a validated `path` / `dataUrl` stays inline
 * on the request (the feed fences the path again when it registers previews).
 */
import { statSync } from 'node:fs'
import { basename } from 'node:path'
import { resolvePathAgainstRoots } from '../../agent/tools/resolve-path.js'
import { resolveContentType } from '../../local/attachments.js'
import { getRemoteWorkspace } from '../../agent/session-workspace.js'
import type { PresentRequestWire, PresentItemWire } from '../../plugin/present-contract.js'

/** Mirrors web `MAX_PRESENT_ITEMS` / `MAX_INLINE_CHARS` / `MAX_PRESENT_*`. */
export const MAX_PRESENT_ITEMS = 18
export const MAX_FILE_BYTES = 8 * 1024 * 1024
export const MAX_INLINE_CHARS = 80_000
export const MAX_PRESENT_CSS_CHARS = 24_000
export const MAX_PRESENT_HTML_CHARS = 48_000
const MAX_DATA_URL_BYTES = 1.5 * 1024 * 1024

const DATA_URL_OK = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

type Args = Record<string, unknown>

function str(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const t = v.trim()
  return t ? t : undefined
}

function asMode(raw: unknown): 'pick_one' | 'pick_many' | 'confirm' {
  if (raw === 'pick_many' || raw === 'confirm') return raw
  return 'pick_one'
}

function asLayout(raw: unknown, itemCount: number): 'nine' | 'grid' | 'list' | 'row' | 'custom' {
  if (raw === 'nine' || raw === 'grid' || raw === 'list' || raw === 'row' || raw === 'custom')
    return raw
  return itemCount <= 9 ? 'nine' : 'grid'
}

function parseDataUrl(raw: string): { mime: string; body: number } | { error: string } {
  const m = /^data:([^;,]+);base64,(.+)$/is.exec(raw.trim())
  if (!m) return { error: 'dataUrl 须为 data:<mime>;base64,...' }
  const mime = m[1]!.toLowerCase()
  if (!DATA_URL_OK.has(mime)) return { error: `不支持的 dataUrl mime: ${mime}` }
  // base64 length → byte length without materializing the buffer: the request
  // carries the dataUrl inline, so only the size matters here.
  const body = Math.floor((m[2]!.length * 3) / 4)
  if (body > MAX_DATA_URL_BYTES) return { error: `dataUrl 超过 ${MAX_DATA_URL_BYTES} bytes` }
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

export type PresentArgsResult =
  { ok: true; request: PresentRequestWire } | { ok: false; error: string }

/**
 * Collect and validate `ui::present` arguments. Returns the normalized request
 * (auto ids `i1, i2, …` with web's `_n` clash suffix, image→file downgrade) or
 * the reason the call must fail — the same reason a web model would read.
 */
export function buildPresentRequest(
  args: Args,
  workspaceRoot: string,
  sessionId?: string,
): PresentArgsResult {
  const rawItems = args.items
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { ok: false, error: 'items 不能为空' }
  }
  if (rawItems.length > MAX_PRESENT_ITEMS) {
    return { ok: false, error: `items 最多 ${MAX_PRESENT_ITEMS} 项` }
  }
  // Web rejects `path` items for a remote session: the file lives on another
  // machine, so a local preview could only show the wrong bytes. A locally
  // bound project keeps its files here, so it can preview them.
  if (getRemoteWorkspace(sessionId)) {
    const needsFile = rawItems.some((it) => {
      if (!it || typeof it !== 'object') return false
      const o = it as Args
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
  const usedIds = new Set<string>()
  const items: PresentItemWire[] = []

  for (let i = 0; i < rawItems.length; i++) {
    const raw = rawItems[i]
    if (!raw || typeof raw !== 'object') return { ok: false, error: `items[${i}] 无效` }
    const o = raw as Args
    const rawKind = o.kind
    if (
      rawKind !== 'image' &&
      rawKind !== 'file' &&
      rawKind !== 'mermaid' &&
      rawKind !== 'markdown' &&
      rawKind !== 'text' &&
      rawKind !== 'html'
    ) {
      return { ok: false, error: `items[${i}].kind 无效` }
    }
    const kind: PresentItemWire['kind'] = rawKind
    let id = str(o.id) ?? `i${i + 1}`
    if (usedIds.has(id)) id = `${id}_${i + 1}`
    usedIds.add(id)

    const item: PresentItemWire = {
      id,
      kind,
      ...(str(o.title) ? { title: str(o.title)! } : {}),
      ...(str(o.caption) ? { caption: str(o.caption)! } : {}),
    }

    if (kind === 'mermaid' || kind === 'markdown' || kind === 'text') {
      const src = str(o[kind]) ?? str(o.text)
      if (!src) return { ok: false, error: `items[${i}] ${kind} 为空` }
      if (src.length > MAX_INLINE_CHARS) return { ok: false, error: `items[${i}] ${kind} 过长` }
      items.push({ ...item, [kind]: src })
      continue
    }
    if (kind === 'html') {
      const src = str(o.html) ?? str(o.text)
      if (!src) return { ok: false, error: `items[${i}] html 为空` }
      if (src.length > MAX_PRESENT_HTML_CHARS) return { ok: false, error: `items[${i}] html 过长` }
      items.push({ ...item, html: src })
      continue
    }

    const dataUrl = str(o.dataUrl)
    const url = str(o.url)
    const path = str(o.path)

    if (kind === 'image' && url && !path && !dataUrl) {
      const href = httpsUrl(url)
      if (!href) return { ok: false, error: `items[${i}].url 仅支持 https` }
      items.push({ ...item, url: href })
      continue
    }

    if (dataUrl) {
      const parsed = parseDataUrl(dataUrl)
      if ('error' in parsed) return { ok: false, error: `items[${i}]: ${parsed.error}` }
      items.push({
        ...item,
        dataUrl,
        ...(str(o.filename) ? { filename: str(o.filename)! } : {}),
      })
      continue
    }

    if (!path) return { ok: false, error: `items[${i}] 需要 path、https url 或 dataUrl` }
    const resolved = resolvePathAgainstRoots(workspaceRoot, path)
    if (!resolved.ok) return { ok: false, error: `items[${i}]: ${resolved.reason}` }
    try {
      const st = statSync(resolved.path)
      if (!st.isFile()) return { ok: false, error: `items[${i}] 不是文件` }
      if (st.size > MAX_FILE_BYTES) {
        return { ok: false, error: `items[${i}] 超过 ${MAX_FILE_BYTES} bytes` }
      }
    } catch (err) {
      return {
        ok: false,
        error: `items[${i}] 无法读取: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
    // Web records the byte size in its provenance audit; this side has no audit
    // store, but the stat above is still what bounds the host's preview read.
    const mime = resolveContentType(undefined, resolved.path)
    const effectiveKind = kind === 'image' && !mime.startsWith('image/') ? 'file' : kind
    items.push({
      ...item,
      kind: effectiveKind,
      path,
      ...(str(o.filename) ? { filename: str(o.filename)! } : { filename: basename(resolved.path) }),
    })
  }

  const css = str(args.css)
  if (css && css.length > MAX_PRESENT_CSS_CHARS) return { ok: false, error: 'css 过长' }
  const html = str(args.html)
  if (html && html.length > MAX_PRESENT_HTML_CHARS) return { ok: false, error: 'html 过长' }

  return {
    ok: true,
    request: {
      prompt,
      mode,
      allowSkip,
      layout: asLayout(args.layout, items.length),
      items,
      ...(css ? { css } : {}),
      ...(html ? { html } : {}),
    },
  }
}
