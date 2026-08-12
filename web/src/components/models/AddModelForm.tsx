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
        className="min-w-0 flex-1 rounded border px-2 py-1 text-sm font-mono"
      />
      <button
        type="button"
        disabled={busy || !modelId.trim()}
        className="rounded bg-gray-900 px-2 py-1 text-xs text-white disabled:opacity-50"
        onClick={() => onSubmit(modelId.trim())}
      >
        添加
      </button>
      <button type="button" className="rounded border px-2 py-1 text-xs" onClick={onCancel}>
        取消
      </button>
    </div>
  )
}
