import { useEffect, useState } from 'react'
import { toolLabel } from '../fixtures'
import type { ToolCard } from '../types'

export function ToolRow({ tool }: { tool: ToolCard }) {
  const [open, setOpen] = useState(tool.status === 'done')
  useEffect(() => {
    if (tool.status === 'done') setOpen(true)
  }, [tool.status])
  const done = tool.status === 'done'
  return (
    <div className="tool">
      <button
        type="button"
        className="tool-head"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <strong>{tool.description}</strong>
        <span className="name">{toolLabel(tool.name)}</span>
        <span className={done ? 'state ok' : 'state run'}>{done ? '完成' : '运行中'}</span>
      </button>
      {open ? (
        <div className="tool-body">
          <p>参数</p>
          <pre>{tool.args}</pre>
          <p>结果</p>
          <pre>{done ? tool.result : '运行中…'}</pre>
        </div>
      ) : null}
    </div>
  )
}
