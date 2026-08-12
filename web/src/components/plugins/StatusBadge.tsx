import type { PluginHubEntry } from '@waw/shared-types'
import { STATUS_LABEL } from './pluginConstants'

interface StatusBadgeProps {
  status: PluginHubEntry['status']
  message?: string
}

export function StatusBadge({ status, message }: StatusBadgeProps) {
  const color =
    status === 'connected'
      ? 'bg-green-100 text-green-800'
      : status === 'error'
        ? 'bg-red-100 text-red-800'
        : 'bg-gray-100 text-gray-700'

  return (
    <span className={`rounded px-2 py-0.5 text-xs ${color}`} title={message}>
      {STATUS_LABEL[status]}
      {message ? ` · ${message}` : ''}
    </span>
  )
}
