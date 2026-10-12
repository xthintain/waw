import { Composer } from './Composer'
import { Transcript } from './Transcript'

export function ChatPage() {
  return (
    <section className="chat-page" aria-label="聊天">
      <Transcript />
      <Composer />
    </section>
  )
}
