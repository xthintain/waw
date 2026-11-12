// web_search：内置工具。调用本地 searxng（JSON API）联网搜索，返回结构化结果。
// searxng 元搜索聚合多家引擎；本项目以 Docker 运行（127.0.0.1:8888）。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { ToolHandler } from '@desktop/shared/tools/tool-registry'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('web-search', 'tool', 'basic')

export function searxngBaseUrl(): string {
  return process.env.SEARXNG_URL?.trim() || 'http://127.0.0.1:8888'
}

export interface WebSearchResult {
  title: string
  url: string
  content?: string
}

export interface WebSearchResponse {
  query: string
  count: number
  results: WebSearchResult[]
}

export const webSearchTool: ToolDefinition = {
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
  usage:
    '联网搜索（经 searxng），返回结构化结果（标题/URL/摘要）。查询外部信息、调研规范/文档、获取最新资料时使用。',
  source: 'builtin',
}

function textResult(data: unknown, isError = false): CallToolResult {
  return {
    content: [
      { type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) },
    ],
    ...(isError ? { isError: true } : {}),
  }
}

/** 调 searxng JSON API。fetch 可注入（单测 mock）。 */
export async function searchSearxng(
  query: string,
  opts: { limit?: number; language?: string; fetchImpl?: typeof fetch; baseUrl?: string } = {},
): Promise<WebSearchResponse> {
  const fetchImpl = opts.fetchImpl ?? fetch
  const base = opts.baseUrl ?? searxngBaseUrl()
  const limit = Math.max(1, Math.min(20, opts.limit ?? 6))
  const lang = opts.language ?? 'en'
  const url = `${base}/search?q=${encodeURIComponent(query)}&format=json&language=${encodeURIComponent(lang)}`
  const res = await fetchImpl(url)
  if (!res.ok) throw new Error(`searxng http ${res.status}`)
  const j = (await res.json()) as {
    query?: string
    results?: Array<{ title?: string; url?: string; content?: string }>
  }
  const results: WebSearchResult[] = (j.results ?? [])
    .filter((r) => r.title && r.url)
    .slice(0, limit)
    .map((r) => ({
      title: r.title ?? '',
      url: r.url ?? '',
      content: r.content ? r.content.slice(0, 300) : undefined,
    }))
  return { query: j.query ?? query, count: results.length, results }
}

export const webSearchHandler: ToolHandler = async (args, ctx): Promise<CallToolResult> => {
  const requestId = ctx.requestId
  const query = String(args.query ?? '').trim()
  log.info(
    {
      requestId,
      event: 'web_search.start',
      query: query || undefined,
      limit: args.limit ?? undefined,
    },
    'web::search start',
  )
  const t0 = Date.now()
  if (!query) {
    log.warn(
      { requestId, event: 'web_search.failed', ms: Date.now() - t0, reason: 'empty query' },
      'web::search empty query',
    )
    return textResult({ error: 'query is required' }, true)
  }
  try {
    const resp = await searchSearxng(query, {
      limit: typeof args.limit === 'number' ? args.limit : undefined,
      language: typeof args.language === 'string' ? args.language : undefined,
    })
    log.info(
      { requestId, event: 'web_search.done', ms: Date.now() - t0, query, count: resp.count },
      'web::search done',
    )
    if (resp.count === 0) {
      return textResult({ query, count: 0, notice: '无结果，可尝试换关键词或英文' })
    }
    return textResult(resp)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    log.error(
      { requestId, event: 'web_search.failed', ms: Date.now() - t0, query, err: msg },
      'web::search failed',
    )
    return textResult(
      { error: `web_search 失败: ${msg}`, hint: '确认 searxng 已运行（SEARXNG_URL）' },
      true,
    )
  }
}
