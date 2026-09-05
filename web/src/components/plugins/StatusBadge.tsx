import type { PluginHubEntry } from '@waw/shared-types'
import { STATUS_LABEL } from './pluginConstants'

interface StatusBadgeProps {
  status: PluginHubEntry['status']
  message?: string
  /** hook 条目没有进程连接，connected 展示为「已启用」 */
  kind?: PluginHubEntry['kind']
}

export function StatusBadge({ status, message, kind }: StatusBadgeProps) {
  const color =
    status === 'connected'
      ? 'bg-green-100 text-green-800'
      : status === 'error'
        ? 'bg-red-100 text-red-800'
        : 'bg-gray-100 text-gray-700'
  const label = kind === 'hook' && status === 'connected' ? '已启用' : STATUS_LABEL[status]

  return (
    <span
      className={`max-w-full truncate rounded px-1.5 py-0.5 text-[10px] ${color}`}
      title={message ? `${label} · ${message}` : label}
    >
      {label}
    </span>
  )
}
