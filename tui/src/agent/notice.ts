// Structured notices: the single place the TUI kernel turns run-level hints and
// failures into `metaKind: 'notice'` blocks. `text` is still filled so the CLI
// renderer (and an older desktop build) keeps showing the same line.
import { randomUUID } from 'node:crypto'
import type { TuiNotice, TuiNoticeData, TuiNoticeKind, TuiNoticeSeverity } from '@waw/shared-types'
import type { StreamBlock } from './types.js'

/** What the model endpoint was, when the caller knows it. */
export type NoticeContext = {
  provider?: string
  model?: string
  url?: string
}

/** Build a `meta` block carrying a structured notice plus its CLI text. */
export function noticeMetaBlock(notice: TuiNotice, text: string): StreamBlock {
  return {
    kind: 'meta',
    metaKind: 'notice',
    notice,
    text,
    ...(notice.severity === 'error' ? { err: true } : {}),
  }
}

/** Stable prefix key for a logical event family (one retry loop / one run step). */
export function noticeKey(prefix: string): string {
  return `${prefix}:${randomUUID()}`
}

/** Suggested follow-up action for a provider error message. */
export function noticeActionForError(message: string): TuiNoticeData['action'] {
  if (/401|403|unauthorized|api[\s_-]?key|authentication|未配置/i.test(message)) {
    return 'open-settings'
  }
  return 'regenerate'
}

export function createNotice(input: {
  key?: string
  kind: TuiNoticeKind
  severity: TuiNoticeSeverity
  title?: string
  data?: TuiNoticeData
  at?: number
  final?: boolean
}): TuiNotice {
  return {
    key: input.key ?? `notice:${randomUUID()}`,
    kind: input.kind,
    severity: input.severity,
    ...(input.title ? { title: input.title } : {}),
    ...(input.data && Object.keys(input.data).length > 0 ? { data: input.data } : {}),
    at: input.at ?? Date.now(),
    ...(input.final ? { final: true } : {}),
  }
}

/** Endpoint URL mentioned in a provider error message, if any. */
export function parseErrorEndpoint(message: string): string | undefined {
  const match = /https?:\/\/[^\s"'<>)\]]+/.exec(message)
  if (!match) return undefined
  return match[0].replace(/[.,;:]+$/, '')
}

/** Trim optional fields so the wire notice stays compact. */
function compactData(data: NoticeContext & TuiNoticeData): TuiNoticeData {
  const out: TuiNoticeData = {}
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined && value !== null && value !== '') {
      ;(out as Record<string, unknown>)[key] = value
    }
  }
  return out
}

export function noticeContextData(
  context: NoticeContext | undefined,
  error?: string,
): Pick<TuiNoticeData, 'provider' | 'model' | 'url'> {
  const url = context?.url ?? (error ? parseErrorEndpoint(error) : undefined)
  return compactData({
    ...(context?.provider ? { provider: context.provider } : {}),
    ...(context?.model ? { model: context.model } : {}),
    ...(url ? { url } : {}),
  })
}

// Errors that already emitted their final notice must not be reported a second
// time by the runner's catch-all `llm-error` notice.
const emittedFinal = new WeakSet<object>()

export function markNoticeEmitted(err: unknown): void {
  if (err && (typeof err === 'object' || typeof err === 'function')) {
    emittedFinal.add(err as object)
  }
}

export function wasNoticeEmitted(err: unknown): boolean {
  return Boolean(
    err &&
    (typeof err === 'object' || typeof err === 'function') &&
    emittedFinal.has(err as object),
  )
}

/** Final notice for a run that ended by abort, missing config, or model failure. */
export function runFailureNoticeBlock(input: {
  aborted: boolean
  unconfigured: boolean
  reason: string
  detail: string
  context?: NoticeContext
}): StreamBlock {
  const { aborted, unconfigured, reason, detail, context } = input
  if (aborted) {
    return noticeMetaBlock(
      createNotice({
        kind: 'run-interrupted',
        severity: 'info',
        title: '已中断',
        final: true,
        data: { reason: 'aborted', ...(reason ? { error: detail } : {}) },
      }),
      'run interrupted',
    )
  }
  if (unconfigured) {
    return noticeMetaBlock(
      createNotice({
        kind: 'llm-error',
        severity: 'error',
        title: '模型未配置',
        final: true,
        data: { error: detail, action: 'open-settings', ...noticeContextData(context) },
      }),
      reason,
    )
  }
  return noticeMetaBlock(
    createNotice({
      kind: 'llm-error',
      severity: 'error',
      title: '运行失败',
      final: true,
      data: {
        error: detail,
        action: noticeActionForError(reason),
        ...noticeContextData(context, reason),
      },
    }),
    `run failed · ${detail}`,
  )
}
