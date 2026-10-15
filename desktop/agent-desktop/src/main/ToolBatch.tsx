import { useState } from 'react'
import type { ToolCard } from '../types'
import { ToolRow } from './ToolRow'

const BATCH_SIZE = 5

/** 无正文穿插时：每 5 个工具打成一个可展开折叠栏。 */
export function chunkTools(tools: ToolCard[], size = BATCH_SIZE): ToolCard[][] {
  if (tools.length === 0) return []
  const chunks: ToolCard[][] = []
  for (let i = 0; i < tools.length; i += size) {
    chunks.push(tools.slice(i, i + size))
  }
  return chunks
}

export function ToolBatchList({ tools }: { tools: ToolCard[] }) {
  return (
    <div className="tools">
      {chunkTools(tools).map((batch, index) => (
        <ToolBatch key={batch[0]?.id ?? index} tools={batch} />
      ))}
    </div>
  )
}

function ToolBatch({ tools }: { tools: ToolCard[] }) {
  const running = tools.some((tool) => tool.status === 'running')
  const [open, setOpen] = useState(false)

  const count = tools.length
  const label = `run ${count} 个 tool`

  return (
    <div className={`tool-batch${running ? ' is-run' : ''}${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="tool-batch-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="tool-batch-mark" aria-hidden>
          ⌘
        </span>
        <span className="tool-batch-label">{label}</span>
        <span className="tool-batch-meta">
          {running ? (
            <span className="tool-badge run">
              <i className="tool-spin" aria-hidden />
              运行中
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
        <div className="tool-batch-body">
          {tools.map((tool) => (
            <ToolRow key={tool.id} tool={tool} />
          ))}
        </div>
      ) : null}
    </div>
  )
}
