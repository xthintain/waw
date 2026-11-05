import { useState } from 'react'
import { previewUserText } from '../lib/user-text'

/**
 * A user turn is usually a line or two, but slash expansions and pasted logs
 * can be enormous. The transcript keeps the first 200 characters and offers
 * the rest on demand; the model always receives the full text.
 */
export function UserMessage({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false)
  const preview = previewUserText(text)
  const shown = expanded || !preview.clipped ? text : preview.text
  return (
    <>
      <p className="user">{shown}</p>
      {preview.clipped ? (
        <button
          type="button"
          className="user-more"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? '收起' : `展开全文（${preview.total} 字）`}
        </button>
      ) : null}
    </>
  )
}
