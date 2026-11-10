// `/btw <问题>`：旁路提问。识别用户原话（`displayText`），让消息渲染成旁路卡而非普通气泡。
// 只认命令词本身，`/btwx` 这类前缀不匹配；展开后的整页指令绝不参与识别。

export interface BtwQuestion {
  question: string
}

const BTW_PATTERN = /^\/btw(?:\s+([\s\S]*))?$/i

export function parseBtwMessage(text: string): BtwQuestion | null {
  const match = BTW_PATTERN.exec(text.trim())
  if (!match) return null
  const question = (match[1] ?? '').trim()
  if (!question) return null
  return { question }
}
