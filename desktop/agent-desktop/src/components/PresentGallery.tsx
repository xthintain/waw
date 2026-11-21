/**
 * `ui::present` gallery for the desktop shell.
 *
 * The web agent draws this in the chat column; here it is a modal because the
 * shell already owns a single dialog layer (the same one `HitlDialog` uses).
 * The answer is the gallery's JSON sent through `POST /respond`, which the TUI
 * feed hands back as the tool result — no separate reply route.
 *
 * WHY THE DEFAULT LAYOUT IS NATIVE
 *
 * The gallery used to be one `sandbox="allow-scripts"` srcdoc iframe. A sandboxed
 * frame has an opaque origin, and this browser refuses to load images from an
 * opaque origin at all — every picture card showed a broken-image icon over the
 * checkerboard, the exact "展示残缺" the users reported. Model CSS also cropped
 * non-square images (three-column cells with `object-fit: cover`).
 *
 * So the shell draws the gallery itself: real <img> elements (full image,
 * `contain`, click to zoom), markdown through the transcript's own renderer, and
 * HTML items in a one-way sandbox. The iframe survives only for `custom`
 * layouts, where the model asked for its own markup; images are inlined there
 * as data URLs because a frame with an opaque origin cannot fetch them either.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { buildPresentAnswer, presentItemId, type PresentAction } from '../agent/present-answer'
import {
  buildPresentSrcdoc,
  sanitizePresentHtml,
  type TuiPresentCardView,
} from '../agent/present-sandbox'
import { clearPendingHitl, type PendingHitl } from '../agent/hitl-store'
import { resolveTuiHostBase, tuiRespond } from '../agent/tui-host-api'
import type { TuiPresentItem } from '../agent/tui-types'
import { renderMermaidSvg } from '../lib/mermaid-render'
import { MarkdownBody } from '../main/MarkdownBody'
import { MermaidBlock } from '../main/MermaidBlock'

type ViewItem = TuiPresentCardView & { index: number }

const KIND_LABEL: Record<TuiPresentItem['kind'], string> = {
  image: '图片',
  file: '文件',
  mermaid: '图表',
  markdown: 'Markdown',
  text: '文本',
  html: '界面',
}

function itemTitle(item: ViewItem): string {
  return item.title?.trim() || item.filename?.trim() || item.path?.trim() || item.id || '未命名'
}

export function PresentGallery({ pending }: { pending: PendingHitl }) {
  const request = pending.present
  const mode = request?.mode ?? 'pick_one'
  const layout = request?.layout ?? 'nine'
  const allowSkip = request?.allowSkip === true
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  /** Full-size viewer for an image card; null when closed. */
  const [zoom, setZoom] = useState<string | null>(null)
  /** Images that failed to load, so the card says why instead of a broken icon. */
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set())

  // The model asked for its own markup: one sandboxed document, not our cards.
  const custom = Boolean(request?.html || request?.css) || layout === 'custom'

  const items = useMemo<ViewItem[]>(() => {
    const base = resolveTuiHostBase()
    return (request?.items ?? []).map((item, index) => {
      const id = presentItemId(item, index)
      const embedSrc =
        item.kind === 'image'
          ? (item.dataUrl ??
            item.url ??
            (item.path
              ? `${base}/present/${encodeURIComponent(pending.id)}/${encodeURIComponent(id)}`
              : undefined))
          : undefined
      return { ...item, id, index, ...(embedSrc ? { embedSrc } : {}) }
    })
  }, [pending.id, request])

  // A sandboxed frame cannot load these images either, so a custom layout gets
  // them as data URLs. Failure is not fatal: the card then shows its caption.
  const [inlined, setInlined] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!custom) return
    let cancelled = false
    for (const item of items) {
      const src = item.embedSrc
      if (!src || (!src.startsWith('http') && !src.startsWith('/'))) continue
      if (inlined[item.id!]) continue
      void fetch(src)
        .then((res) => (res.ok ? res.blob() : null))
        .then((blob) => {
          if (!blob || cancelled) return
          const reader = new FileReader()
          reader.onload = () => {
            if (cancelled || typeof reader.result !== 'string') return
            setInlined((prev) => ({ ...prev, [item.id!]: reader.result as string }))
          }
          reader.readAsDataURL(blob)
        })
        .catch(() => undefined)
    }
    return () => {
      cancelled = true
    }
  }, [custom, items, inlined])

  // A custom layout is one sandboxed document: it cannot import mermaid, so
  // diagrams are drawn here first and handed in as SVG.
  const [svgs, setSvgs] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!custom) return
    let cancelled = false
    for (const item of items) {
      const source = item.mermaid
      if (item.kind !== 'mermaid' || !source || svgs[item.id!]) continue
      // The sandbox document is the light cream sheet regardless of the shell
      // theme, so its diagrams use the neutral theme rather than the shell's.
      void renderMermaidSvg(source, 'neutral').then((svg) => {
        if (!svg || cancelled) return
        setSvgs((prev) => ({ ...prev, [item.id!]: svg }))
      })
    }
    return () => {
      cancelled = true
    }
  }, [custom, items, svgs])

  // A new request is a new question even when the modal never unmounted.
  useEffect(() => {
    setSelected(mode === 'confirm' ? items.map((item) => item.id ?? '') : [])
    setComment('')
    setZoom(null)
    setFailed(new Set())
    setSvgs({})
  }, [pending.id, mode, items])

  // The sandbox cannot touch this DOM, so selection comes back as a message.
  useEffect(() => {
    if (!custom) return
    const onMessage = (event: MessageEvent): void => {
      if (event.source !== frameRef.current?.contentWindow) return
      const data = event.data as { source?: unknown; type?: unknown; ids?: unknown } | null
      if (!data || data.source !== 'waw-present' || data.type !== 'selection') return
      if (!Array.isArray(data.ids)) return
      setSelected(data.ids.filter((id): id is string => typeof id === 'string'))
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [custom])

  // Escape closes the zoom viewer first, then the comment field keeps focus.
  useEffect(() => {
    if (!zoom) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      // Esc leaves the viewer; it must not reach the shell's 中断 binding.
      event.stopPropagation()
      setZoom(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [zoom])

  const srcdoc = useMemo(() => {
    if (!custom) return ''
    const withInline = items.map((item) => {
      const inlinedSrc = item.embedSrc && inlined[item.id!] ? inlined[item.id!] : undefined
      const drawn = item.kind === 'mermaid' ? svgs[item.id!] : undefined
      return {
        ...item,
        ...(inlinedSrc ? { embedSrc: inlinedSrc } : {}),
        ...(drawn ? { svg: drawn } : {}),
      }
    })
    return buildPresentSrcdoc({
      mode,
      layout,
      items: withInline,
      ...(request?.css ? { css: request.css } : {}),
      ...(request?.html ? { html: request.html } : {}),
    })
  }, [custom, items, inlined, svgs, layout, mode, request?.css, request?.html])

  if (!request) return null

  const commentTrimmed = comment.trim()
  const canSubmit = mode === 'confirm' || selected.length > 0 || commentTrimmed.length > 0

  const toggle = (id: string): void => {
    if (mode === 'confirm') return
    setSelected((prev) => {
      if (mode === 'pick_many') {
        return prev.includes(id) ? prev.filter((value) => value !== id) : [...prev, id]
      }
      return prev.length === 1 && prev[0] === id ? [] : [id]
    })
  }

  const markFailed = (id: string): void => {
    setFailed((prev) => {
      if (prev.has(id)) return prev
      const next = new Set(prev)
      next.add(id)
      return next
    })
  }

  const submit = async (action: PresentAction): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const answer = buildPresentAnswer({ request, selected, comment, action })
      const ok = await tuiRespond(pending.id, answer, pending.sessionId)
      // The run is still parked until the host accepts the answer; closing the
      // gallery on a failed post would leave the question with no surface.
      if (!ok) return
      clearPendingHitl(pending.id)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-back hitl-back present-back" role="presentation">
      <div
        className="modal present-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="present-title"
      >
        <header className="present-head">
          <div className="present-head__copy">
            <p className="present-kicker">向你展示</p>
            <h2 id="present-title">{request.prompt || '请选择'}</h2>
            <p className="present-hint">
              {mode === 'pick_many'
                ? '可点选多项；都不合适可只写补充说明'
                : mode === 'confirm'
                  ? '确认已查看后继续，也可写下反馈'
                  : '点选一项后确认；都不合适可只写补充说明'}
            </p>
          </div>
          <span className="present-mode" data-mode={mode}>
            {mode === 'pick_many' ? '多选' : mode === 'confirm' ? '确认' : '单选'}
            {items.length > 0 ? ` · ${items.length} 项` : ''}
          </span>
        </header>

        {custom ? (
          <iframe
            ref={frameRef}
            className="present-frame"
            title={request.prompt || '画廊'}
            sandbox="allow-scripts"
            srcDoc={srcdoc}
          />
        ) : (
          <div className={`present-gallery present-layout-${layout}`}>
            {items.map((item) => (
              <PresentCard
                key={item.id}
                item={item}
                selected={selected.includes(item.id ?? '')}
                confirmMode={mode === 'confirm'}
                failed={failed.has(item.id ?? '')}
                onToggle={() => toggle(item.id ?? '')}
                onZoom={item.embedSrc ? () => setZoom(item.embedSrc!) : undefined}
                onFailed={() => markFailed(item.id ?? '')}
              />
            ))}
          </div>
        )}

        <label className="present-comment">
          <span>补充说明（可选）</span>
          <textarea
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            placeholder="例如：都不合适、用第二张、图里红框那块"
          />
        </label>
        <div className="modal-actions">
          {allowSkip ? (
            <button
              type="button"
              className="btn ghost"
              disabled={busy}
              onClick={() => void submit('skip')}
            >
              跳过
            </button>
          ) : null}
          <button
            type="button"
            className="btn solid"
            disabled={busy || !canSubmit}
            onClick={() => void submit(mode === 'confirm' ? 'ack' : 'select')}
          >
            {mode === 'confirm'
              ? '我看过了'
              : selected.length === 0 && commentTrimmed
                ? '提交反馈'
                : '确认选择'}
          </button>
        </div>
      </div>
      {zoom ? (
        <div
          className="present-zoom"
          role="presentation"
          onClick={() => setZoom(null)}
          aria-label="查看大图"
        >
          <img src={zoom} alt="" onClick={(event) => event.stopPropagation()} />
          <span className="present-zoom-hint">点击空白处或按 Esc 关闭</span>
        </div>
      ) : null}
    </div>
  )
}

function PresentCard({
  item,
  selected,
  confirmMode,
  failed,
  onToggle,
  onZoom,
  onFailed,
}: {
  item: ViewItem
  selected: boolean
  confirmMode: boolean
  failed: boolean
  onToggle: () => void
  onZoom?: () => void
  onFailed: () => void
}) {
  const title = itemTitle(item)
  return (
    <div
      className={`present-card${selected ? ' is-selected' : ''}`}
      data-kind={item.kind}
      role="button"
      tabIndex={0}
      aria-pressed={confirmMode ? undefined : selected}
      onClick={onToggle}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        onToggle()
      }}
    >
      <div className="present-card-head">
        <span className="present-card-title" title={title}>
          {title}
        </span>
        <span className="present-kind">{KIND_LABEL[item.kind] ?? item.kind}</span>
      </div>
      <PresentMedia item={item} title={title} failed={failed} onZoom={onZoom} onFailed={onFailed} />
      {item.caption ? <p className="present-caption">{item.caption}</p> : null}
    </div>
  )
}

function PresentMedia({
  item,
  title,
  failed,
  onZoom,
  onFailed,
}: {
  item: ViewItem
  title: string
  failed: boolean
  onZoom?: () => void
  onFailed: () => void
}) {
  if (item.kind === 'image') {
    if (!item.embedSrc || failed) {
      return (
        <div className="present-missing">
          <span>图片未能加载</span>
          {item.path ? <code>{item.path}</code> : null}
        </div>
      )
    }
    return (
      <div className="present-media">
        <img
          src={item.embedSrc}
          alt={title}
          loading="lazy"
          onClick={(event) => {
            // Zoom, not select: the card's own click would toggle a choice the
            // user only meant to look at.
            event.stopPropagation()
            onZoom?.()
          }}
          onError={onFailed}
        />
      </div>
    )
  }
  if (item.kind === 'html' && item.html) {
    return (
      <div className="present-media present-media-html">
        <iframe
          className="present-card-frame"
          title={title}
          sandbox=""
          srcDoc={presentCardDoc(item.html)}
        />
      </div>
    )
  }
  if (item.kind === 'markdown' && (item.markdown || item.text)) {
    return (
      <div className="present-media present-media-md">
        <MarkdownBody text={item.markdown ?? item.text ?? ''} />
      </div>
    )
  }
  if (item.kind === 'mermaid' && item.mermaid) {
    return (
      <div className="present-media present-media-mermaid">
        <MermaidBlock source={item.mermaid} />
      </div>
    )
  }
  const body = item.text ?? item.mermaid ?? ''
  if (body) {
    return (
      <div className="present-media present-media-text">
        <pre>{body}</pre>
      </div>
    )
  }
  return (
    <div className="present-missing present-file">
      <span className="present-file-icon" aria-hidden>
        📄
      </span>
      <span>{item.filename ?? item.path ?? title}</span>
    </div>
  )
}

/** A self-contained document for one HTML card; inline SVG is allowed, scripts are not. */
function presentCardDoc(html: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:transparent;color:#2a2118;font:12px/1.45 system-ui,sans-serif}
body{padding:6px;box-sizing:border-box;overflow:auto}
img,svg{max-width:100%;max-height:100%}
</style></head><body>${sanitizePresentHtml(html)}</body></html>`
}
