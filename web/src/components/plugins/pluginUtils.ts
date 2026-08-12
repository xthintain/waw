import type { PluginHubEntry } from '@waw/shared-types'
import { pluginHubApi } from '../../services/api'

export async function handleRemove(
  entry: PluginHubEntry,
  reload: () => Promise<void>,
  setErr: (value: string | null) => void,
): Promise<void> {
  if (!window.confirm(`确定删除插件「${entry.name}」？`)) return

  try {
    await pluginHubApi.remove(entry.id)
    await reload()
  } catch (error) {
    setErr(error instanceof Error ? error.message : String(error))
  }
}

export function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString()
  } catch {
    return iso
  }
}
