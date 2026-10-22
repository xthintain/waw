import type { ToolRegistry } from '../../tool-registry.js'
import { runShell } from '../../run-shell.js'
import { jsonResult, textResult } from '../_result.js'

export function registerDesktopWebTools(registry: ToolRegistry, workspaceRoot: string): void {
  registry.upsert(
    {
      name: 'web::fetch',
      description: '用 curl 拉取 URL 文本（desktop：本机 curl）。',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          maxBytes: { type: 'number' },
        },
        required: ['url'],
      },
      source: 'builtin',
      category: 'web',
    },
    async (args, ctx) => {
      const url = String(args.url ?? '').trim()
      if (!url) return textResult('url required', true)
      const max = typeof args.maxBytes === 'number' ? args.maxBytes : 200_000
      const result = await runShell({
        command: `curl -fsSL --max-time 30 ${JSON.stringify(url)} | head -c ${max}`,
        cwd: workspaceRoot,
        signal: ctx.signal,
        timeoutMs: 35_000,
      })
      if ((result.exitCode ?? 1) !== 0) {
        return textResult(result.stderr || result.stdout || 'fetch failed', true)
      }
      return textResult(result.stdout)
    },
  )

  registry.upsert(
    {
      name: 'web::search',
      description: '经本地 SearXNG 搜索（SEARXNG_URL，默认 http://127.0.0.1:8888）。',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          limit: { type: 'number' },
        },
        required: ['query'],
      },
      source: 'builtin',
      category: 'web',
    },
    async (args, ctx) => {
      const query = String(args.query ?? '').trim()
      if (!query) return textResult('query required', true)
      const limit = typeof args.limit === 'number' ? args.limit : 5
      const base = (process.env.SEARXNG_URL || 'http://127.0.0.1:8888').replace(/\/$/, '')
      const url = `${base}/search?q=${encodeURIComponent(query)}&format=json`
      const result = await runShell({
        command: `curl -fsSL --max-time 20 ${JSON.stringify(url)}`,
        cwd: workspaceRoot,
        signal: ctx.signal,
        timeoutMs: 25_000,
      })
      if ((result.exitCode ?? 1) !== 0) {
        return textResult(
          result.stderr || `SearXNG 不可达（${base}）。可设置 SEARXNG_URL 或改用 web::fetch。`,
          true,
        )
      }
      try {
        const data = JSON.parse(result.stdout) as { results?: Array<Record<string, unknown>> }
        const hits = (data.results ?? []).slice(0, limit).map((r) => ({
          title: r.title,
          url: r.url,
          content: r.content,
        }))
        return jsonResult({ query, count: hits.length, hits })
      } catch {
        return textResult(result.stdout.slice(0, 4000))
      }
    },
  )
}
