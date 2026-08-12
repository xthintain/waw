import type { PluginHubEntry } from '@waw/shared-types'

export function ToolList({ tools }: { tools: PluginHubEntry['tools'] }) {
  if (tools.length === 0) {
    return <p className="mt-3 text-sm text-gray-500">暂无已注册工具</p>
  }

  return (
    <div className="mt-3 overflow-x-auto rounded bg-gray-50 p-2">
      <table className="min-w-full text-left text-xs">
        <thead className="text-gray-500">
          <tr>
            <th className="px-2 py-1">工具名</th>
            <th className="px-2 py-1">说明</th>
          </tr>
        </thead>
        <tbody>
          {tools.map((tool) => (
            <tr key={tool.name} className="border-t border-gray-200">
              <td className="px-2 py-1 font-mono">{tool.name}</td>
              <td className="px-2 py-1 text-gray-700">{tool.description ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
