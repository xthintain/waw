// `/btw` 旁路提问卡：用户原话只显示命令一行，展示上从主线气泡里区分出来。
export function BtwCard({ question }: { question: string }) {
  return (
    <div className="chat-btw-card">
      <div className="chat-btw-card__head">
        <code className="chat-btw-card__cmd">/btw</code>
        <span>旁路提问 · 不写入主线上下文</span>
      </div>
      <p className="chat-btw-card__question">{question}</p>
    </div>
  )
}
