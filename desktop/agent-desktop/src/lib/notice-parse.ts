/**
 * Legacy fallback: turn old plain-text host meta / error / interrupted events
 * into the same `TuiNotice` shape the new host sends. Read-only — never edits
 * message prose (the mapping layer must stop appending notice text to `text`).
 */
import type { TuiNotice, TuiNoticeData, TuiNoticeKind, TuiNoticeSeverity } from '@waw/shared-types'

function hashText(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

export function parseErrorEndpoint(message: string): string | undefined {
  const match = /https?:\/\/[^\s"'<>)\]]+/.exec(message)
  if (!match) return undefined
  return match[0].replace(/[.,;:]+$/, '')
}

function actionForError(message: string): TuiNoticeData['action'] {
  if (/401|403|unauthorized|api[\s_-]?key|authentication|未配置/i.test(message)) {
    return 'open-settings'
  }
  return 'regenerate'
}

function parseDurationMs(text: string): number | undefined {
  const match = /(\d+(?:\.\d+)?)\s*(ms|s)\b/i.exec(text)
  if (!match) return undefined
  const value = Number(match[1])
  if (!Number.isFinite(value)) return undefined
  return match[2]!.toLowerCase() === 's' ? Math.round(value * 1000) : Math.round(value)
}

function legacyNotice(
  kind: TuiNoticeKind,
  severity: TuiNoticeSeverity,
  title: string,
  text: string,
  data: TuiNoticeData = {},
  extra: { key?: string; final?: boolean } = {},
): TuiNotice {
  return {
    key: extra.key ?? `legacy:${kind}:${hashText(text)}`,
    kind,
    severity,
    title,
    data,
    at: Date.now(),
    ...(extra.final ? { final: true } : {}),
  }
}

/**
 * Parse one legacy `meta` block's text. Recognised patterns mirror the TUI
 * wording; anything else becomes a generic notice instead of body prose.
 */
export function noticeFromLegacyMeta(text: string, err?: boolean): TuiNotice | null {
  const raw = (text ?? '').trim()
  if (!raw) return null

  const retry = /^模型请求中断（([\s\S]+)），(\d+)s 后进行第 (\d+)\/(\d+) 次重试$/.exec(raw)
  if (retry) {
    const error = retry[1]!
    const maxAttempts = Number(retry[4])
    return legacyNotice(
      'llm-retry',
      'warn',
      '模型请求重试',
      raw,
      {
        attempt: Number(retry[3]),
        maxAttempts,
        delayMs: Number(retry[2]) * 1000,
        retryable: true,
        error,
        url: parseErrorEndpoint(error),
      },
      { key: `legacy-retry:${hashText(error)}:${maxAttempts}` },
    )
  }

  if (/^run failed(?:\s*·|\b)/.test(raw)) {
    const error = raw.replace(/^run failed\s*·?\s*/, '') || raw
    return legacyNotice(
      'llm-error',
      'error',
      '运行失败',
      raw,
      {
        error,
        url: parseErrorEndpoint(error),
        action: actionForError(error),
      },
      { final: true },
    )
  }

  if (raw === 'run interrupted' || /^已中断(?:\s*[·:：]|$)/.test(raw)) {
    return legacyNotice(
      'run-interrupted',
      'info',
      '已中断',
      raw,
      { reason: raw === 'run interrupted' ? 'aborted' : raw.replace(/^已中断\s*[·:：]?\s*/, '') },
      { final: true },
    )
  }

  if (/^模型没有返回任何内容/.test(raw)) {
    return legacyNotice(
      'empty-response',
      'error',
      '模型没有返回内容',
      raw,
      { error: raw, action: 'open-model' },
      { final: true },
    )
  }

  const nonStream = /^上游未流式\s*·\s*整段\s*(\d+)\s*字在\s*(.+?)\s*后一次到达$/.exec(raw)
  if (nonStream) {
    const durationMs = parseDurationMs(nonStream[2]!)
    return legacyNotice('non-stream', 'info', '上游未流式', raw, {
      chars: Number(nonStream[1]),
      ...(durationMs !== undefined ? { durationMs } : {}),
      error: raw,
    })
  }

  if (/^上下文已达\s*90%\s*硬上限/.test(raw)) {
    return legacyNotice('context-warning', 'warn', '上下文接近硬上限', raw, { error: raw })
  }

  if (/^模块集未替换[:：]/.test(raw)) {
    return legacyNotice('plugin', 'warn', '模块集未替换', raw, {
      error: raw.replace(/^模块集未替换[:：]\s*/, ''),
      source: 'plugin',
    })
  }

  if (/^[（(]宿主中断/.test(raw)) {
    return legacyNotice('host-restart', 'info', '宿主中断', raw, { error: raw })
  }

  if (/不完整的工具调用/.test(raw)) {
    return legacyNotice(
      'tool-loop',
      'error',
      '工具调用不完整',
      raw,
      { error: raw, stage: 'tools', action: 'regenerate' },
      { final: true },
    )
  }

  if (/^已达到本次运行的最大模型轮数/.test(raw)) {
    return legacyNotice('tool-loop', 'warn', '达到最大模型轮数', raw, {
      error: raw,
      stage: 'rounds',
    })
  }

  if (err && /未配置.*API Key|API Key.*未配置/i.test(raw)) {
    return legacyNotice(
      'llm-error',
      'error',
      '模型未配置',
      raw,
      { error: raw, action: 'open-settings' },
      { final: true },
    )
  }

  const severity: TuiNoticeSeverity = err ? 'error' : 'info'
  return legacyNotice(
    'generic',
    severity,
    err ? '错误' : '提示',
    raw,
    { error: raw, url: parseErrorEndpoint(raw) },
    { final: Boolean(err) },
  )
}

export function noticeFromErrorEvent(message: string): TuiNotice {
  const error = message.trim()
  const url = parseErrorEndpoint(error)
  return {
    key: `error:${hashText(error)}`,
    kind: 'llm-error',
    severity: 'error',
    title: '运行失败',
    data: { error, ...(url ? { url } : {}), action: actionForError(error) },
    at: Date.now(),
    final: true,
  }
}

export function noticeFromInterruptEvent(reason: string): TuiNotice {
  return {
    key: `interrupt:${hashText(reason)}`,
    kind: 'run-interrupted',
    severity: 'info',
    title: '已中断',
    data: { reason },
    at: Date.now(),
    final: true,
  }
}
