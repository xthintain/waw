import type { SkillHubConfig } from '@waw/shared-types'

interface SkillConfigFormProps {
  value: SkillHubConfig
  onChange: (value: SkillHubConfig) => void
}

export function SkillConfigForm({ value, onChange }: SkillConfigFormProps) {
  return (
    <div className="space-y-2 text-sm">
      <label className="block">
        path
        <input
          className="mt-1 w-full rounded border px-2 py-1 font-mono text-xs"
          placeholder=".cursor/skills/my-skill/SKILL.md"
          value={value.path}
          onChange={(event) => onChange({ ...value, path: event.target.value })}
        />
      </label>
      <label className="block">
        host
        <select
          className="mt-1 w-full rounded border px-2 py-1"
          value={value.host ?? 'cursor'}
          onChange={(event) => onChange({ ...value, host: event.target.value })}
        >
          <option value="cursor">cursor</option>
          <option value="claude">claude</option>
          <option value="codex">codex</option>
          <option value="kimi">kimi</option>
        </select>
      </label>
    </div>
  )
}
