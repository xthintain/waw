import { isBuiltinSlashName } from '../slash/registry'
import { setPluginSlash } from './registry'
import { commandsFromSlashExport } from './slash-export'
import type { SlashContribution } from './types'

export interface SlashPluginSource {
  list(): string[]
  import(name: string, fresh: boolean): Promise<{ slash?: unknown }>
}

export type SlashDetectReport = {
  ok: boolean
  checked: number
  commands: { plugin: string; name: string; description: string }[]
  rejected: { plugin: string; name: string; reason: string }[]
}

let source: SlashPluginSource | null = null
/** Plugins the user switched off: never import them, even to scan slash. */
let disabled = new Set<string>()
/**
 * The last module instance the loader actually ran, per plugin. Re-importing
 * would create a fresh module whose module-level `slash` closure is not bound
 * to a factory run (the runner would read as "still loading").
 */
const activeSlash = new Map<string, unknown>()

/** Files that are not UI plugins and must not be evaluated as one. */
const NOT_UI_PLUGINS = new Set(['core-manager'])

export function bindSlashSource(next: SlashPluginSource, off: Iterable<string> = []): void {
  source = next
  disabled = new Set(off)
}

/** Keep the scan in step with the Settings switch. */
export function markSlashDisabled(name: string, off: boolean): void {
  if (off) disabled.add(name)
  else disabled.delete(name)
}

/** Record the module the loader just imported (its `slash` export included). */
export function noteSlashModule(name: string, slash: unknown): void {
  activeSlash.set(name, slash)
}

export function forgetSlashModule(name: string): void {
  activeSlash.delete(name)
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
    if (disabled.has(name) || NOT_UI_PLUGINS.has(name)) {
      setPluginSlash(name, [])
      continue
    }
    try {
      let slash: unknown
      if (activeSlash.has(name)) {
        slash = activeSlash.get(name)
      } else {
        // A plugin the loader has not seen (added after boot): import once and
        // remember the instance so later scans do not re-instantiate it.
        const mod = await source.import(name, true)
        slash = mod.slash
        activeSlash.set(name, slash)
      }
      if (slash == null) {
        setPluginSlash(name, [])
        continue
      }
      rejected.push(...registerSlashExport(name, slash))
      const parsed = commandsFromSlashExport(slash)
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
