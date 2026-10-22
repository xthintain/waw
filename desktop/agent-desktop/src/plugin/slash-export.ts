import type { SlashContribution } from './types'

const NAME = /^[a-z][a-z0-9-]{0,31}$/

export type SlashExportCommand = {
  name: string
  description: string
  usage?: string
  argsRequired?: boolean
  argPlaceholder?: string
  run?: SlashContribution['run']
}

/** A plugin supports slash when it exports `slash` (array or function). */
export function commandsFromSlashExport(slash: unknown): {
  commands: SlashExportCommand[]
  rejected: { name: string; reason: string }[]
} {
  let value: unknown = slash
  if (typeof slash === 'function') {
    try {
      value = (slash as () => unknown)()
    } catch (err) {
      return {
        commands: [],
        rejected: [{ name: '', reason: err instanceof Error ? err.message : String(err) }],
      }
    }
  }
  if (!Array.isArray(value)) {
    return { commands: [], rejected: [{ name: '', reason: 'slash 导出不是命令数组' }] }
  }
  const commands: SlashExportCommand[] = []
  const rejected: { name: string; reason: string }[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!item || typeof item !== 'object') {
      rejected.push({ name: '', reason: '命令不是对象' })
      continue
    }
    const row = item as SlashExportCommand
    const name = String(row.name ?? '')
      .trim()
      .toLowerCase()
    if (!NAME.test(name)) {
      rejected.push({ name: name || String(row.name ?? ''), reason: '名称无效' })
      continue
    }
    if (seen.has(name)) {
      rejected.push({ name, reason: '同一插件内重名' })
      continue
    }
    if (typeof row.description !== 'string' || !row.description.trim()) {
      rejected.push({ name, reason: '缺少 description' })
      continue
    }
    seen.add(name)
    commands.push({ ...row, name, description: row.description.trim() })
  }
  return { commands, rejected }
}
