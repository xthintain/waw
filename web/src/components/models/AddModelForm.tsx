import { useState } from 'react'

export function AddModelForm({
  busy,
  onCancel,
  onSubmit,
}: {
  busy: boolean
  onCancel: () => void
  onSubmit: (modelId: string) => void
}) {
  const [modelId, setModelId] = useState('')
  return (
    <div className="mt-2 flex gap-2">
      <input
        type="text"
        placeholder="模型 ID，如 gpt-4o"
        value={modelId}
        onChange={(e) => setModelId(e.target.value)}
        className="ui-field min-w-0 flex-1 font-mono text-sm"
      />
      <button
        type="button"
        disabled={busy || !modelId.trim()}
        className="ui-btn-primary !px-2 !py-1 text-xs"
        onClick={() => onSubmit(modelId.trim())}
      >
        添加
      </button>
      <button type="button" className="ui-btn-ghost text-xs" onClick={onCancel}>
        取消
      </button>
    </div>
  )
}
