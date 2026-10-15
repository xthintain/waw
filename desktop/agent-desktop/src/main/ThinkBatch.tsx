import { useState } from 'react'
import type { ThinkingPart } from '../types'
import { ThinkingBlock } from './ThinkingBlock'

const BATCH_SIZE = 5

export function chunkThinking(parts: ThinkingPart[], size = BATCH_SIZE): ThinkingPart[][] {
  if (parts.length === 0) return []
  const chunks: ThinkingPart[][] = []
  for (let i = 0; i < parts.length; i += size) {
    chunks.push(parts.slice(i, i + size))
  }
  return chunks
}

export function ThinkBatchList({ parts }: { parts: ThinkingPart[] }) {
  if (parts.length === 0) return null
  /** 单段不套外层批次栏，避免多余点击 */
  if (parts.length === 1) {
    return (
      <div className="response-meta">
        <ThinkingBlock block={parts[0]!} />
      </div>
    )
  }
  return (
    <div className="response-meta">
      {chunkThinking(parts).map((batch, index) => (
        <ThinkBatch key={batch[0]?.id ?? index} parts={batch} />
      ))}
    </div>
  )
}

function ThinkBatch({ parts }: { parts: ThinkingPart[] }) {
  const streaming = parts.some((p) => p.status === 'streaming')
  const [open, setOpen] = useState(false)
  const count = parts.length
  const label = `think ${count} 段`

  return (
    <div className={`think-batch${streaming ? ' is-run' : ''}${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="think-batch-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="think-batch-mark" aria-hidden>
          ✦
        </span>
        <span className="think-batch-label">{label}</span>
        <span className="think-batch-meta">
          {streaming ? (
            <span className="tool-badge run">
              <i className="tool-spin" aria-hidden />
              思考中
            </span>
          ) : (
            <span className="tool-badge ok">完成</span>
          )}
          <span className="tool-chevron" data-open={open ? '1' : '0'}>
            ▾
          </span>
        </span>
      </button>
      {open ? (
        <div className="think-batch-body">
          {parts.map((block) => (
            <ThinkingBlock key={block.id} block={block} />
          ))}
        </div>
      ) : null}
    </div>
  )
}
