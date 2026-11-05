import { useState } from 'react'
import type { ThinkingPart } from '../types'
import { CollapseTail } from './CollapseTail'
import { ThinkingBlock } from './ThinkingBlock'

/**
 * 与工具栏同一规则：无打断时连续思考进同一折叠，不按 5 段硬拆。
 */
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
      <ThinkBatch parts={parts} />
    </div>
  )
}

function ThinkBatch({ parts }: { parts: ThinkingPart[] }) {
  const streaming = parts.some((p) => p.status === 'streaming')
  const [open, setOpen] = useState(false)
  const count = parts.length
  const label = count === 1 ? 'thought 1 block' : `thought ${count} blocks`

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
            <span className="think-badge run">Thinking</span>
          ) : (
            <span className="think-badge ok">Done</span>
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
      {open ? <CollapseTail onClick={() => setOpen(false)} /> : null}
    </div>
  )
}
