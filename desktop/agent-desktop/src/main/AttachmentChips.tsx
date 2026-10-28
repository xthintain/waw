import type { MessageAttachment } from '../types'

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1
    ? name
        .slice(dot + 1)
        .toUpperCase()
        .slice(0, 4)
    : 'FILE'
}

/**
 * The web agent's user bubble shows sent files above the text. History only
 * keeps names/sizes/types (the host owns the bytes), so the chip must render
 * without a preview URL and without an id to fetch.
 */
export function AttachmentChips({
  items,
  onRemove,
}: {
  items: MessageAttachment[]
  onRemove?: (id: string) => void
}) {
  if (items.length === 0) return null
  return (
    <ul className="attachment-chips">
      {items.map((item) => (
        <li
          className="attachment-chip"
          key={item.id || `${item.name}:${item.size}:${item.contentType}`}
          title={`${item.name} · ${formatFileSize(item.size)}`}
        >
          {item.previewUrl ? (
            <img className="attachment-thumb" src={item.previewUrl} alt="" />
          ) : (
            <span className="attachment-ext" aria-hidden>
              {extensionOf(item.name)}
            </span>
          )}
          <span className="attachment-meta">
            <span className="attachment-name">{item.name}</span>
            <span className="attachment-size">{formatFileSize(item.size)}</span>
          </span>
          {onRemove ? (
            <button
              type="button"
              className="attachment-remove"
              aria-label={`移除 ${item.name}`}
              title="移除附件"
              onClick={() => onRemove(item.id)}
            >
              ×
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  )
}
