import { isBuiltinSlashName } from '../slash/registry'
import { setPluginSlash } from './registry'
import { commandsFromSlashExport } from './slash-export'
import type { PluginSource } from './backend/loader'
import type { SlashContribution } from './types'

export type SlashDetectReport = {
  ok: boolean
  checked: number
  commands: { plugin: string; name: string; description: string }[]
  rejected: { plugin: string; name: string; reason: string }[]
}

let source: PluginSource | null = null

export function bindSlashSource(next: PluginSource): void {
  source = next
}

/** Register one plugin's `slash` export. Builtins and invalid rows are dropped. */
export function registerSlashExport(
  pluginId: string,
  slash: unknown,
): SlashDetectReport['rejected'] {
  const parsed = commandsFromSlashExport(slash)
  const rejected = parsed.rejected.map((item) => ({ ...item, plugin: pluginId }))
  const accepted: SlashContribution[] = []
  for (const command of parsed.commands) {
    if (isBuiltinSlashName(command.name)) {
      rejected.push({ plugin: pluginId, name: command.name, reason: '与内置斜杠冲突' })
      continue
    }
    if (typeof command.run !== 'function') {
      rejected.push({ plugin: pluginId, name: command.name, reason: '缺少 run' })
      continue
    }
    accepted.push({
      name: command.name,
      description: command.description,
      usage: command.usage,
      argsRequired: command.argsRequired,
      argPlaceholder: command.argPlaceholder,
      run: command.run,
    })
  }
  setPluginSlash(pluginId, accepted)
  return rejected
}

/**
 * Re-read every plugin module and register slash exports.
 * Desktop boot registers once inside the loader; the model calls `slash::scan` to run this again.
 */
export async function detectPluginSlash(): Promise<SlashDetectReport> {
  if (!source) {
    return { ok: false, checked: 0, commands: [], rejected: [] }
  }
  const commands: SlashDetectReport['commands'] = []
  const rejected: SlashDetectReport['rejected'] = []
  const names = source.list()
  for (const name of names) {
    try {
      const mod = await source.import(name, true)
      if (mod.slash == null) {
        setPluginSlash(name, [])
        continue
      }
      rejected.push(...registerSlashExport(name, mod.slash))
      const parsed = commandsFromSlashExport(mod.slash)
      for (const command of parsed.commands) {
        if (isBuiltinSlashName(command.name) || typeof command.run !== 'function') continue
        commands.push({ plugin: name, name: command.name, description: command.description })
      }
    } catch (err) {
      rejected.push({
        plugin: name,
        name: '',
        reason: err instanceof Error ? err.message : String(err),
      })
    }
  }
  return { ok: true, checked: names.length, commands, rejected }
}
