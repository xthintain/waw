import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import { jsonResult, textResult } from '../_result.js'

export function registerDesktopSessionTools(registry: ToolRegistry, ports: DesktopToolPorts): void {
  registry.upsert(
    {
      name: 'session::set_title',
      description: '设置当前会话标题。',
      inputSchema: {
        type: 'object',
        properties: { title: { type: 'string' } },
        required: ['title'],
      },
      source: 'builtin',
      category: 'session',
    },
    async (args) => {
      const title = String(args.title ?? '').trim()
      if (!title) return textResult('title required', true)
      ports.session.setTitle(title)
      return jsonResult({ ok: true, title, sessionId: ports.session.getId() })
    },
  )

  registry.upsert(
    {
      name: 'session::search_context',
      description: '在本机 TUI JSONL 会话中搜索文本（无 PG）。',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          limit: { type: 'number' },
        },
        required: ['query'],
      },
      source: 'builtin',
      category: 'session',
    },
    async (args) => {
      const query = String(args.query ?? '')
        .trim()
        .toLowerCase()
      if (!query) return textResult('query required', true)
      const limit = typeof args.limit === 'number' ? args.limit : 20
      const dir = join(ports.configDir, 'sessions')
      const hits: Array<{ file: string; snippet: string }> = []
      try {
        const files = (await readdir(dir)).filter((f) => f.endsWith('.jsonl'))
        for (const file of files) {
          if (hits.length >= limit) break
          const raw = await readFile(join(dir, file), 'utf8')
          const idx = raw.toLowerCase().indexOf(query)
          if (idx >= 0) {
            hits.push({
              file,
              snippet: raw.slice(Math.max(0, idx - 80), idx + query.length + 80),
            })
          }
        }
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true)
      }
      return jsonResult({ query, count: hits.length, hits })
    },
  )
}
