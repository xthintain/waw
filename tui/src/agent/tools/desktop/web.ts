import type { ToolRegistry } from '../../tool-registry.js'
import { curlBinary, runShell, shellQuote } from '../../run-shell.js'
import { jsonResult, textResult } from '../_result.js'
import { resolveDesktopRoot, type DesktopRoot } from './root.js'
import { allowPrivateFetchFromEnv, validateFetchUrl } from './web-url.js'

const BODY_LIMIT = 2000
const STATUS_MARK = '__HTTP_STATUS__:'

function searxngBaseUrl(): string {
  return process.env.SEARXNG_URL?.trim() || 'http://127.0.0.1:8888'
}

export function registerDesktopWebTools(registry: ToolRegistry, root: DesktopRoot): void {
  // Contract and output copied from services/agent-service http-fetch.tool.ts:
  // status code on the first line, body truncated to 2000 chars.
  registry.upsert(
    {
      name: 'web::fetch',
      description: 'GET 请求一个 URL，返回 HTTP 状态码与响应体文本（截断到 2000 字符）',
      inputSchema: {
        type: 'object',
        properties: { url: { type: 'string', description: '要请求的完整 URL' } },
        required: ['url'],
      },
      usage:
        '已是完整 URL、只想把那一页/接口的文本取回来时用（GET 一条就走，自动跟随跳转）；要找资料先 web::search，正文超 2000 字符会被截断，长文用 shell::exec 分段取（Windows 写 curl.exe，裸 curl 在 5.1 是 Invoke-WebRequest 别名）。',
      source: 'builtin',
      category: 'web',
    },
    async (args, ctx) => {
      const rawUrl = String(args.url ?? '').trim()
      if (!rawUrl) return textResult('url is required', true)
      const check = validateFetchUrl(rawUrl, allowPrivateFetchFromEnv())
      if (!check.ok) return textResult(check.error, true)
      const command =
        `${curlBinary()} -sS -L --max-time 30 --proto =http,https --proto-redir =http,https ` +
        `-w '\n${STATUS_MARK}%{http_code}' -- ${shellQuote(check.url)}`
      const result = await runShell({
        command,
        cwd: resolveDesktopRoot(root, ctx.sessionId),
        signal: ctx.signal,
        timeoutMs: 35_000,
        maxOutputBytes: 65_536,
      })
      if (result.timedOut) return textResult('fetch failed: timeout', true)
      if (result.exitCode !== 0 && result.exitCode !== null) {
        const detail = (result.stderr || result.stdout || `exit ${result.exitCode}`).trim()
        return textResult(`fetch failed: ${detail}`, true)
      }
      const raw = result.stdout
      const markAt = raw.lastIndexOf(STATUS_MARK)
      let status = '0'
      let body = raw
      if (markAt >= 0) {
        status = raw.slice(markAt + STATUS_MARK.length).trim()
        body = raw.slice(0, markAt).replace(/\n$/, '')
      }
      return textResult(`${status}\n${body.slice(0, BODY_LIMIT)}`)
    },
  )

  registry.upsert(
    {
      name: 'web::search',
      description:
        '联网搜索（经本地 searxng 元搜索引擎）。返回结构化结果（标题/URL/摘要）。用于查询外部信息、调研规范/文档、获取最新资料。',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词（英文加引号可精确匹配）' },
          limit: { type: 'number', description: '返回结果数上限（默认 6，最大 20）' },
          language: { type: 'string', description: '语言（如 en/zh，默认 en）' },
        },
        required: ['query'],
      },
      usage: '还没有具体 URL、要先找资料时用；拿到链接再用 web::fetch 取正文。',
      source: 'builtin',
      category: 'web',
    },
    async (args, ctx) => {
      const query = String(args.query ?? '').trim()
      if (!query) return jsonResult({ error: 'query is required' }, true)
      const limit = Math.max(1, Math.min(20, typeof args.limit === 'number' ? args.limit : 6))
      const language = typeof args.language === 'string' ? args.language : 'en'
      const base = searxngBaseUrl().replace(/\/$/, '')
      const url = `${base}/search?q=${encodeURIComponent(query)}&format=json&language=${encodeURIComponent(language)}`
      try {
        const res = await fetch(url, { signal: ctx.signal })
        if (!res.ok) throw new Error(`searxng http ${res.status}`)
        const body = (await res.json()) as {
          query?: string
          results?: Array<{ title?: string; url?: string; content?: string }>
        }
        const results = (body.results ?? [])
          .filter((r) => r.title && r.url)
          .slice(0, limit)
          .map((r) => ({
            title: r.title ?? '',
            url: r.url ?? '',
            content: r.content ? r.content.slice(0, 300) : undefined,
          }))
        if (results.length === 0) {
          return jsonResult({ query, count: 0, notice: '无结果，可尝试换关键词或英文' })
        }
        return jsonResult({ query: body.query ?? query, count: results.length, results })
      } catch (err) {
        return jsonResult(
          {
            error: `web_search 失败: ${err instanceof Error ? err.message : String(err)}`,
            hint: '确认 searxng 已运行（SEARXNG_URL）',
          },
          true,
        )
      }
    },
  )
}
