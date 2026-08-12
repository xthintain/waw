import type { PluginPackageConfig } from '@waw/shared-types'

interface PluginConfigFormProps {
  value: PluginPackageConfig
  onChange: (value: PluginPackageConfig) => void
}

export function PluginConfigForm({ value, onChange }: PluginConfigFormProps) {
  return (
    <div className="space-y-2 text-sm">
      <label className="block">
        packageRef
        <input
          className="mt-1 w-full rounded border px-2 py-1 font-mono text-xs"
          placeholder="npm 包名或 ./local/plugin"
          value={value.packageRef}
          onChange={(event) => onChange({ ...value, packageRef: event.target.value })}
        />
      </label>
      <label className="block">
        version（可选）
        <input
          className="mt-1 w-full rounded border px-2 py-1 font-mono text-xs"
          value={value.version ?? ''}
          onChange={(event) => onChange({ ...value, version: event.target.value || undefined })}
        />
      </label>
    </div>
  )
}
