import type { McpHubConfig } from '@waw/shared-types'

interface McpConfigFormProps {
  value: McpHubConfig
  onChange: (value: McpHubConfig) => void
}

export function McpConfigForm({ value, onChange }: McpConfigFormProps) {
  return (
    <div className="space-y-2 text-sm">
      <label className="block">
        command
        <input
          className="mt-1 w-full rounded border px-2 py-1 font-mono text-xs"
          value={value.command}
          onChange={(event) => onChange({ ...value, command: event.target.value })}
        />
      </label>
      <label className="block">
        args（JSON 数组）
        <input
          className="mt-1 w-full rounded border px-2 py-1 font-mono text-xs"
          value={JSON.stringify(value.args ?? [])}
          onChange={(event) => {
            try {
              onChange({ ...value, args: JSON.parse(event.target.value) as string[] })
            } catch {
              // 编辑中允许非法 JSON
            }
          }}
        />
      </label>
      <label className="block">
        env（JSON 对象）
        <textarea
          className="mt-1 w-full rounded border px-2 py-1 font-mono text-xs"
          rows={3}
          value={JSON.stringify(value.env ?? {}, null, 0)}
          onChange={(event) => {
            try {
              onChange({
                ...value,
                env: JSON.parse(event.target.value) as Record<string, string>,
              })
            } catch {
              // ignore
            }
          }}
        />
      </label>
    </div>
  )
}
