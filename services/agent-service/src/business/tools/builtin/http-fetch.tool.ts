// http_fetch：统一经 runShell 调用 curl（与 shell_exec / browser_use 同执行底层）。
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import { curlBinary, runShell, shellQuote } from '../../../shared/run-shell'
import type { ToolHandler } from '../surface/tool-registry'
import { layerLogger } from '../../../shared/logger'

const log = layerLogger('http-fetch', 'tool', 'basic')

export const httpFetchTool: ToolDefinition = {
  name: 'web::fetch',
  description: 'GET 请求一个 URL，返回 HTTP 状态码与响应体文本（截断到 2000 字符）',
  inputSchema: {
    type: 'object',
    properties: { url: { type: 'string', description: '要请求的完整 URL' } },
    required: ['url'],
  },
  usage: 'GET 请求一个 URL，返回 HTTP 状态码与响应体文本（截断到 2000 字符）。',
  source: 'builtin',
}

const BODY_LIMIT = 2000
const STATUS_MARK = '__HTTP_STATUS__:'

export const httpFetchHandler: ToolHandler = async (args, ctx): Promise<CallToolResult> => {
  const url = String(args.url ?? '').trim()
  log.info(
    { requestId: ctx.requestId, event: 'http_fetch.start', url: url || undefined },
    'web::fetch start',
  )
  const t0 = Date.now()
  if (!url) {
    log.warn(
      {
        requestId: ctx.requestId,
        event: 'http_fetch.failed',
        ms: Date.now() - t0,
        reason: 'empty url',
      },
      'web::fetch empty url',
    )
    return { content: [{ type: 'text', text: 'url is required' }], isError: true }
  }
  try {
    // -sS：静默但保留错误；-L：跟随重定向；-w 把状态码打到 stdout 末尾。
    // Windows 走 curl.exe（PowerShell 5.1 的裸 curl 是 Invoke-WebRequest 别名）。
    const command = `${curlBinary()} -sS -L --max-time 30 -w '\n${STATUS_MARK}%{http_code}' ${shellQuote(url)}`
    const result = await runShell({
      command,
      signal: ctx.signal,
      timeoutMs: 35_000,
      maxOutputBytes: 65_536,
      cgroupPath: ctx.cgroupPath,
      systemdSlice: ctx.systemdSlice,
    })

    if (result.timedOut) {
      log.warn(
        {
          requestId: ctx.requestId,
          event: 'http_fetch.failed',
          ms: Date.now() - t0,
          reason: 'timeout',
        },
        'web::fetch timeout',
      )
      return { content: [{ type: 'text', text: 'fetch failed: timeout' }], isError: true }
    }
    if (result.exitCode !== 0 && result.exitCode !== null) {
      const detail = (result.stderr || result.stdout || `exit ${result.exitCode}`).trim()
      log.warn(
        {
          requestId: ctx.requestId,
          event: 'http_fetch.failed',
          ms: Date.now() - t0,
          reason: detail,
        },
        'web::fetch curl failed',
      )
      return { content: [{ type: 'text', text: `fetch failed: ${detail}` }], isError: true }
    }

    const raw = result.stdout
    const markAt = raw.lastIndexOf(STATUS_MARK)
    let status = '0'
    let body = raw
    if (markAt >= 0) {
      status = raw.slice(markAt + STATUS_MARK.length).trim()
      body = raw.slice(0, markAt).replace(/\n$/, '')
    }
    log.info(
      {
        requestId: ctx.requestId,
        event: 'http_fetch.done',
        ms: Date.now() - t0,
        status: Number(status) || undefined,
      },
      'web::fetch done',
    )
    return { content: [{ type: 'text', text: `${status}\n${body.slice(0, BODY_LIMIT)}` }] }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    log.error(
      { requestId: ctx.requestId, event: 'http_fetch.failed', ms: Date.now() - t0, err: msg },
      'web::fetch failed',
    )
    return { content: [{ type: 'text', text: `fetch failed: ${msg}` }], isError: true }
  }
}
