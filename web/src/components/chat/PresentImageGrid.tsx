// 主页面画廊：图片 JWT 出图；文件/文本同样用主栏卡片，不走 iframe。
import type { PresentItem, PresentItemKind, PresentLayout } from '@waw/shared-types'
import { AuthImage } from '../AuthImage'

const KIND_LABEL: Record<PresentItemKind, string> = {
  image: '图片',
  file: '文件',
  mermaid: '图示',
  markdown: '文档',
  text: '文本',
  html: '页面',
}

export function isNativePresentItem(item: PresentItem): boolean {
  if (
    item.kind === 'image' ||
    item.kind === 'file' ||
    item.kind === 'text' ||
    item.kind === 'markdown'
  ) {
    return true
  }
  return Boolean(item.previewUrl && item.mime?.startsWith('image/'))
}

export function presentPreviewSrc(
  callId: string,
  item: PresentItem,
  index: number,
): string | undefined {
  if (item.previewUrl) return item.previewUrl
  if (item.kind === 'image' || item.mime?.startsWith('image/')) {
    return `/api/present/${encodeURIComponent(callId)}/${encodeURIComponent(item.id || `i${index + 1}`)}`
  }
  return undefined
}

export function formatPresentSize(size?: number): string | undefined {
  if (size == null || !Number.isFinite(size)) return undefined
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

function fileGlyph(item: PresentItem): string {
  const name = `${item.filename ?? item.title ?? ''} ${item.mime ?? ''}`.toLowerCase()
  if (name.includes('pdf')) return 'PDF'
  if (/\.(zip|tar|gz|7z|rar)\b/.test(name) || name.includes('zip')) return 'ZIP'
  if (/\.(ts|tsx|js|jsx|json|go|py|rs)\b/.test(name) || name.includes('json')) return '{ }'
  if (/\.(md|txt)\b/.test(name)) return 'MD'
  if (name.includes('csv') || name.includes('xls')) return '表'
  return 'FILE'
}

function galleryMod(layout: PresentLayout | undefined, count: number): string {
  if (count <= 1) return 'present-gallery--hero'
  if (layout === 'list') return 'present-gallery--list'
  if (layout === 'row') return 'present-gallery--row'
  if (layout === 'nine') return 'present-gallery--nine'
  return 'present-gallery--grid'
}

function galleryCols(layout: PresentLayout | undefined, count: number): number | undefined {
  if (count <= 1) return undefined
  if (layout === 'list' || layout === 'row') return undefined
  if (count === 2) return 2
  return 3
}

export function PresentImageGrid({
  callId,
  items,
  selected,
  onPick,
  layout,
}: {
  callId: string
  items: PresentItem[]
  selected?: string[]
  onPick?: (id: string) => void
  layout?: PresentLayout
}) {
  const native = items.filter(isNativePresentItem)
  if (native.length === 0) return null
  const cols = galleryCols(layout, native.length)
  return (
    <div
      className={`present-gallery ${galleryMod(layout, native.length)}`}
      data-cols={cols ? String(cols) : undefined}
      data-count={String(native.length)}
    >
      {native.map((item, index) => (
        <PresentCard
          key={item.id}
          callId={callId}
          item={item}
          index={index}
          selected={selected?.includes(item.id) === true}
          onPick={onPick}
          hero={native.length === 1}
        />
      ))}
    </div>
  )
}

function PresentCard({
  callId,
  item,
  index,
  selected,
  onPick,
  hero,
}: {
  callId: string
  item: PresentItem
  index: number
  selected: boolean
  onPick?: (id: string) => void
  hero: boolean
}) {
  const src = presentPreviewSrc(callId, item, index)
  const showImage = Boolean(src) && (item.kind === 'image' || item.mime?.startsWith('image/'))
  const title = item.title ?? item.filename ?? item.id
  const size = formatPresentSize(item.size ?? item.provenance?.size)
  const interactive = Boolean(onPick)

  return (
    <button
      type="button"
      data-present-id={item.id}
      data-kind={item.kind}
      data-selected={selected ? 'true' : 'false'}
      disabled={!interactive}
      onClick={() => onPick?.(item.id)}
      className={`present-card${hero ? ' present-card--hero' : ''}${showImage ? ' present-card--image' : ''}${item.kind === 'file' && !showImage ? ' present-card--file' : ''}${item.kind === 'text' || item.kind === 'markdown' ? ' present-card--text' : ''}`}
    >
      <div className="present-card__meta">
        <span className="present-card__title">{title}</span>
        <span className="present-card__kind">{KIND_LABEL[item.kind] ?? item.kind}</span>
      </div>
      {showImage && src ? (
        <div className="present-frame">
          <AuthImage
            src={src}
            alt={title}
            className="present-frame__img"
            placeholder={<div className="present-ph">载入图片…</div>}
            fallback={<div className="present-ph">{item.filename ?? '图片预览不可用'}</div>}
          />
        </div>
      ) : item.kind === 'file' ? (
        <div className="present-file">
          <span className="present-file__badge" aria-hidden>
            {fileGlyph(item)}
          </span>
          <span className="present-file__name">{item.filename ?? title}</span>
          {size ? <span className="present-file__size">{size}</span> : null}
          {item.mime ? <span className="present-file__mime">{item.mime}</span> : null}
        </div>
      ) : (
        <pre className="present-note">{item.markdown ?? item.text ?? title}</pre>
      )}
      {item.caption ? <p className="present-card__cap">{item.caption}</p> : null}
      {selected ? (
        <span className="present-card__check" aria-hidden>
          已选
        </span>
      ) : null}
    </button>
  )
}
