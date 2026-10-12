import type { ChatMessage } from '../types'
import { ToolRow } from './ToolRow'

export function ResponseCard({ message }: { message: ChatMessage }) {
  if (!message.text && message.tools.length === 0) return null
  return (
    <div className="response">
      {message.text ? <p className="prose">{message.text}</p> : null}
      {message.tools.length > 0 ? (
        <div className="tools">
          {message.tools.map((tool) => (
            <ToolRow key={tool.id} tool={tool} />
          ))}
        </div>
      ) : null}
    </div>
  )
}
