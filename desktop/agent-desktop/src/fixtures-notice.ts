import type { TuiNotice } from '@waw/shared-types'
import type { TuiStreamBlock } from './agent/tui-types'
import { messagesFromTuiBlocks } from './agent/tui-history'
import { appendNotice, appendText } from './lib/message-segments'
import type { ChatMessage } from './types'

function demoNoticeAssistant(now: number): ChatMessage {
  let message: ChatMessage = {
    id: 'demo-notice-assistant',
    role: 'assistant',
    text: '',
    tools: [],
    thinking: [],
    segments: [],
  }
  message = appendText(
    message,
    '这次运行里的重试、恢复、失败与提示都走结构化卡片，不再写进正文段落。\n',
  )
  const endpoint = 'https://api.example.com/v1/chat/completions'
  const notices: TuiNotice[] = [
    {
      key: 'demo-retry-live',
      kind: 'llm-retry',
      severity: 'warn',
      title: '模型请求重试',
      data: {
        attempt: 2,
        maxAttempts: 5,
        delayMs: 30_000,
        retryable: true,
        error: `Post "${endpoint}": dial tcp 10.0.0.8:443: i/o timeout`,
        provider: '示例供应商',
        model: 'demo-model',
        url: endpoint,
      },
      at: now,
    },
    {
      key: 'demo-retry-ok',
      kind: 'llm-retry-recovered',
      severity: 'success',
      title: '模型请求已恢复',
      data: {
        retries: 2,
        attempt: 2,
        maxAttempts: 5,
        error: `Post "${endpoint}": dial tcp 10.0.0.8:443: i/o timeout`,
        provider: '示例供应商',
        model: 'demo-model',
        url: endpoint,
      },
      at: now + 1000,
      final: true,
    },
    {
      key: 'demo-retry-fail',
      kind: 'llm-retry-failed',
      severity: 'error',
      title: '模型请求失败',
      data: {
        retries: 5,
        attempt: 5,
        maxAttempts: 5,
        retryable: false,
        error: `Post "${endpoint}": HTTP 502 Bad Gateway`,
        provider: '示例供应商',
        model: 'demo-model',
        url: endpoint,
        action: 'regenerate',
      },
      at: now + 2000,
      final: true,
    },
    {
      key: 'demo-info',
      kind: 'non-stream',
      severity: 'info',
      title: '上游未流式',
      data: {
        chars: 1842,
        durationMs: 1280,
        provider: '示例供应商',
        model: 'demo-model',
      },
      at: now + 3000,
    },
    {
      key: 'demo-warn',
      kind: 'context-warning',
      severity: 'warn',
      title: '上下文接近硬上限',
      data: {
        reason: '达到 90% 硬上限',
        error: '上下文已达 90% 硬上限，但没有可压缩的内容；本轮继续。',
      },
      at: now + 4000,
    },
  ]
  for (const notice of notices) message = appendNotice(message, notice)
  message = appendText(message, '\n正文仍保持纯文本段拼接，不包含任何提示前缀。')
  return message
}

const LEGACY_NOTICE_BLOCKS: TuiStreamBlock[] = [
  { kind: 'user', text: '旧会话的 legacy 文本回退' },
  { kind: 'text', text: '这是一段旧会话正文，后面的提示来自历史 meta 文本的回退解析。\n' },
  {
    kind: 'meta',
    text: '模型请求中断（Post "https://legacy.example.com/v1/chat": connection reset），3s 后进行第 1/5 次重试',
  },
  {
    kind: 'meta',
    text: '模型请求中断（Post "https://legacy.example.com/v1/chat": connection reset），6s 后进行第 2/5 次重试',
  },
  { kind: 'meta', text: '模块集未替换：legacy 插件集在旧宿主中未生效' },
  { kind: 'meta', text: '上下文已达 90% 硬上限，但没有可压缩的内容；本轮继续。' },
  { kind: 'meta', text: '上游未流式 · 整段 1200 字在 2.4s 后一次到达' },
  {
    kind: 'meta',
    err: true,
    text: 'run failed · Post "https://legacy.example.com/v1/chat": HTTP 503 Service Unavailable',
  },
]

export function demoNoticeMessages(now: number): ChatMessage[] {
  return [
    {
      id: 'demo-notice-user',
      role: 'user',
      text: '演示结构化提示与错误',
      tools: [],
      thinking: [],
    },
    demoNoticeAssistant(now),
    ...messagesFromTuiBlocks(LEGACY_NOTICE_BLOCKS),
  ]
}
