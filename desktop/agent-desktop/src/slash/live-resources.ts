/**
 * `$` resources for the LIVE (tui-host) runtime.
 *
 * The web build fed `$` from its own Hub; this shell has no such store, so it
 * asks the host it is actually talking to: `/plugins` (skill books + MCP
 * servers) and `/plugin-files` (`*.plugin.mjs`). Without this the dispatcher
 * received an empty list and every `$name` answered "当前 Hub 无已安装资源" —
 * even when the host had a dozen books installed.
 *
 * A skill book is keyed by its ID, not its display name: the prompt index and
 * `skill::read { id }` both speak the id, so that is what `$` must match too.
 */
import type { TuiPluginFileRow } from '../agent/tui-host-api'
import type { TuiServerRow } from '../agent/tui-types'
import type { SlashResourceItem } from './types'

export function hostSlashResources(
  servers: TuiServerRow[],
  files: TuiPluginFileRow[],
): SlashResourceItem[] {
  const items: SlashResourceItem[] = []
  const seen = new Set<string>()

  for (const row of servers) {
    const isSkill = row.kind === 'skill' || row.transport === 'file'
    const name = isSkill ? row.id : row.name
    if (!name || seen.has(name)) continue
    seen.add(name)
    const description = row.description ?? (isSkill ? row.name : undefined)
    items.push({
      id: row.id,
      name,
      kind: isSkill ? 'skill' : 'mcp',
      ...(description ? { description } : {}),
      loaded: row.enabled,
      status: row.state,
    })
  }

  for (const file of files) {
    if (!file.name || seen.has(file.name)) continue
    seen.add(file.name)
    items.push({
      id: `file:${file.name}`,
      name: file.name,
      kind: 'plugin',
      ...(file.reason ? { description: file.reason } : {}),
      loaded: file.state === 'loaded',
      status: file.state,
    })
  }

  return items
}
