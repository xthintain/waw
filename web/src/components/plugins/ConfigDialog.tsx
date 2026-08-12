import { useState } from 'react'
import type {
  McpHubConfig,
  PluginHubEntry,
  PluginPackageConfig,
  SkillHubConfig,
} from '@waw/shared-types'
import { pluginHubApi } from '../../services/api'
import { EMPTY_MCP, EMPTY_PLUGIN, EMPTY_SKILL, KIND_LABEL } from './pluginConstants'
import { McpConfigForm } from './McpConfigForm'
import { PluginConfigForm } from './PluginConfigForm'
import { PluginDialog } from './PluginDialog'
import { SkillConfigForm } from './SkillConfigForm'

interface ConfigDialogProps {
  entry: PluginHubEntry
  onClose: () => void
  onSaved: () => void | Promise<void>
}

export function ConfigDialog({ entry, onClose, onSaved }: ConfigDialogProps) {
  const [name, setName] = useState(entry.name)
  const [description, setDescription] = useState(entry.description ?? '')
  const [mcp, setMcp] = useState<McpHubConfig>(
    entry.kind === 'mcp' ? (entry.config as McpHubConfig) : { ...EMPTY_MCP },
  )
  const [skill, setSkill] = useState<SkillHubConfig>(
    entry.kind === 'skill' ? (entry.config as SkillHubConfig) : { ...EMPTY_SKILL },
  )
  const [plugin, setPlugin] = useState<PluginPackageConfig>(
    entry.kind === 'plugin' ? (entry.config as PluginPackageConfig) : { ...EMPTY_PLUGIN },
  )
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const submit = async () => {
    setSaving(true)
    setErr(null)
    const config = entry.kind === 'mcp' ? mcp : entry.kind === 'skill' ? skill : plugin

    try {
      await pluginHubApi.update(entry.id, {
        name,
        description: description || undefined,
        config,
      })
      await onSaved()
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <PluginDialog title={`配置 · ${entry.name}`} onClose={onClose}>
      <p className="mb-3 text-xs text-gray-500">
        类型：{KIND_LABEL[entry.kind]} · id={entry.id}
      </p>
      <label className="mb-2 block text-sm">
        名称
        <input
          className="mt-1 w-full rounded border px-2 py-1"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label className="mb-2 block text-sm">
        说明
        <input
          className="mt-1 w-full rounded border px-2 py-1"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
      </label>
      {entry.kind === 'mcp' && <McpConfigForm value={mcp} onChange={setMcp} />}
      {entry.kind === 'skill' && <SkillConfigForm value={skill} onChange={setSkill} />}
      {entry.kind === 'plugin' && <PluginConfigForm value={plugin} onChange={setPlugin} />}
      {err && <p className="mt-2 text-sm text-red-600">{err}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className="rounded border px-3 py-1 text-sm" onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          disabled={saving}
          className="rounded bg-gray-900 px-3 py-1 text-sm text-white disabled:opacity-50"
          onClick={() => void submit()}
        >
          {saving ? '保存中…' : '保存配置'}
        </button>
      </div>
    </PluginDialog>
  )
}
