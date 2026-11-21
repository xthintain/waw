/**
 * Netdisk failures as the settings panel renders them: what failed, why, and
 * the provider's diagnostic fields as labelled rows. Provider strings arrive
 * as one sentence (`读取远端项目身份失败：baidu errno -9: http_status=200: …`);
 * splitting them here keeps that plumbing out of the UI.
 */

export type NetdiskProblemScope = 'status' | 'save' | 'login' | 'sync' | 'pull' | 'verify' | 'bind'

export type NetdiskProblemMeta = { label: string; value: string }

export type NetdiskProblem = {
  title: string
  reason: string
  meta: NetdiskProblemMeta[]
}

const SCOPE_TITLE: Record<NetdiskProblemScope, string> = {
  status: '读取网盘状态失败',
  save: '保存应用凭据失败',
  login: '登录失败',
  sync: '同步失败',
  pull: '从网盘拉取失败',
  verify: '校验失败',
  bind: '绑定远端项目失败',
}

const STAGE_LABEL: Record<string, string> = {
  remote_layout: '准备远端目录',
  node_block_upload: '上传快照数据',
  content_object_upload: '上传文件内容',
  branch_index_update: '更新分支索引',
  branch_list_update: '更新分支清单',
  branch_ref_update: '更新分支引用',
  head_ref_update: '更新 HEAD',
  sync_upload: '同步快照',
}

const ERRNO_REASON: Record<string, string> = {
  '-1': '百度接口内部错误',
  '-2': '接口参数错误',
  '-4': '请求过于频繁',
  '-6': '登录凭据无效',
  '-7': '没有访问权限',
  '-8': '远端已存在同名内容',
  '-9': '远端路径不存在',
  '-10': '网盘空间不足',
}

function errnoReason(code: string): string {
  return ERRNO_REASON[code] ?? `百度接口返回错误 ${code}`
}

function recordOf(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
}

function textOf(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : ''
}

function numberOf(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0
}

function retryText(attempt: number, nextRetryMs: number, nowMs: number): string {
  const left = nextRetryMs > 0 ? Math.max(0, nextRetryMs - nowMs) : 0
  const rounds = attempt > 0 ? `第 ${attempt + 1} 次尝试` : ''
  if (left <= 0) return rounds
  const seconds = Math.ceil(left / 1_000)
  const wait = seconds >= 60 ? `${Math.ceil(seconds / 60)} 分钟` : `${seconds} 秒`
  return [rounds, `${wait}后`].filter(Boolean).join(' · ')
}

function interfaceLabel(kind: string, code: string, httpStatus: number): string {
  const http = httpStatus > 0 ? `HTTP ${httpStatus}` : ''
  if (kind === 'local') return '本地'
  if (kind === 'errno') {
    return ['百度接口', code ? `errno ${code}` : '', http].filter(Boolean).join(' · ')
  }
  if (kind === 'http') {
    return ['百度接口', http || (code ? `HTTP 错误 ${code}` : '')].filter(Boolean).join(' · ')
  }
  return [kind ? '接口' : '百度接口', kind, code, http].filter(Boolean).join(' · ')
}

const BAIDU_ERROR = /baidu\s+([A-Za-z]+)\s+(-?\d+)/

function fromRaw(raw: string): Pick<NetdiskProblem, 'reason' | 'meta'> {
  const baidu = BAIDU_ERROR.exec(raw)
  if (baidu) {
    const kind = baidu[1]
    const code = baidu[2]
    const context = raw
      .slice(0, baidu.index)
      .replace(/[:：]\s*$/, '')
      .trim()
    const http = Number(/http_status=(\d+)/.exec(raw)?.[1] ?? 0)
    const request = /request_id=([\w-]+)/.exec(raw)?.[1] ?? ''
    const meta: NetdiskProblemMeta[] = [{ label: '接口', value: interfaceLabel(kind, code, http) }]
    if (request) meta.push({ label: '请求 ID', value: request })
    const reason = errnoReason(code)
    return { reason: context ? `${context}：${reason}` : reason, meta }
  }
  if (/abort/i.test(raw)) return { reason: '请求在完成前被中断', meta: [] }
  if (/timeout|timed out|超时/i.test(raw)) return { reason: '请求超时', meta: [] }
  if (/fetch failed|network|econn|enotfound/i.test(raw)) {
    return { reason: '无法连接到服务', meta: [] }
  }
  return { reason: raw.length > 300 ? `${raw.slice(0, 300)}…` : raw, meta: [] }
}

function fromDiagnostic(
  diag: Record<string, unknown>,
  attempt: number,
  nextRetryMs: number,
  commitId: string,
  nowMs: number,
): Pick<NetdiskProblem, 'reason' | 'meta'> | null {
  const stage = textOf(diag.stage)
  const kind = textOf(diag.errorKind)
  const code = textOf(diag.errorCode)
  const httpStatus = numberOf(diag.httpStatus)
  const requestId = textOf(diag.requestId)
  const message = textOf(diag.message)
  if (!stage && !kind && !code && !message && httpStatus === 0) return null

  let reason = '未知错误'
  if (kind === 'local') {
    reason = '本地数据处理失败'
  } else if (kind === 'errno' || (!kind && code)) {
    reason = errnoReason(code)
  } else if (kind === 'http' || httpStatus > 0) {
    reason = httpStatus > 0 ? `网盘接口返回 HTTP ${httpStatus}` : '网盘接口返回错误'
  } else if (message) {
    reason = message
  } else if (kind) {
    reason = `${kind} 请求失败`
  }

  const meta: NetdiskProblemMeta[] = []
  if (stage) meta.push({ label: '阶段', value: STAGE_LABEL[stage] ?? stage })
  if (kind || code || httpStatus > 0) {
    meta.push({ label: '接口', value: interfaceLabel(kind, code, httpStatus) })
  }
  if (message) meta.push({ label: '详情', value: message })
  if (requestId) meta.push({ label: '请求 ID', value: requestId })
  if (commitId) meta.push({ label: '快照', value: commitId.slice(0, 8) })
  const retry = retryText(attempt, nextRetryMs, nowMs)
  if (retry) meta.push({ label: '重试', value: retry })
  return { reason, meta }
}

/**
 * A null return means there is nothing to show: the caller had neither an
 * operation error nor a pending upload diagnostic.
 */
export function describeNetdiskProblem(input: {
  scope: NetdiskProblemScope
  error?: string | null
  diagnostic?: unknown
  attempt?: number
  nextRetryMs?: number
  commitId?: string
  nowMs: number
}): NetdiskProblem | null {
  const diag = recordOf(input.diagnostic)
  if (diag) {
    const parsed = fromDiagnostic(
      diag,
      Math.max(0, Math.trunc(input.attempt ?? 0)),
      input.nextRetryMs ?? 0,
      input.commitId ?? '',
      input.nowMs,
    )
    if (parsed) return { title: SCOPE_TITLE[input.scope], ...parsed }
  }
  const raw = (input.error ?? '').trim()
  if (!raw) return null
  return { title: SCOPE_TITLE[input.scope], ...fromRaw(raw) }
}

/**
 * `batchTotal` is the highest queue depth seen since the queue last drained,
 * so the bar still has a denominator after the first item has gone.
 */
export function syncProgress(
  pending: number,
  batchTotal: number,
): { done: number; total: number; pct: number } {
  const left = Math.max(0, Math.trunc(pending))
  const total = Math.max(left, Math.max(0, Math.trunc(batchTotal)))
  if (total === 0) return { done: 0, total: 0, pct: 100 }
  const done = total - left
  return { done, total, pct: Math.round((done / total) * 100) }
}
