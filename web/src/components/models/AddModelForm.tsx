import { useState } from 'react'

export function AddModelForm({
  busy,
  suggestions,
  onCancel,
  onSubmit,
}: {
  busy: boolean
  suggestions?: string[]
  onCancel: () => void
  onSubmit: (modelId: string) => void
}) {
  const [modelId, setModelId] = useState('')
  return (
    <div className="mt-2 space-y-2">
      <div className="flex gap-2">
        <input
          type="text"
          list={suggestions?.length ? 'remote-model-suggestions' : undefined}
          placeholder="模型 ID，如 gpt-4o"
          value={modelId}
          onChange={(e) => setModelId(e.target.value)}
          className="ui-field min-w-0 flex-1 font-mono text-sm"
        />
        {suggestions && suggestions.length > 0 && (
          <datalist id="remote-model-suggestions">
            {suggestions.map((id) => (
              <option key={id} value={id} />
            ))}
          </datalist>
        )}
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
      {suggestions && suggestions.length > 0 && (
        <div className="flex max-h-36 flex-wrap gap-1 overflow-y-auto">
          {suggestions.slice(0, 40).map((id) => (
            <button
              key={id}
              type="button"
              disabled={busy}
              className="rounded-md bg-[var(--color-panel-deep)] px-1.5 py-0.5 font-mono text-[11px] text-gray-700 hover:bg-orange-50"
              onClick={() => setModelId(id)}
              title={id}
            >
              {id.length > 36 ? `${id.slice(0, 34)}…` : id}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
