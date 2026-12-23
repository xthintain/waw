import type { ToolRegistry } from '../../tool-registry.js'
import { rustOnlyHandler } from '../_result.js'
import type { DesktopRoot } from './root.js'

export function registerDesktopWebTools(registry: ToolRegistry, _root?: DesktopRoot): void {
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
    rustOnlyHandler('web::fetch'),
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
    rustOnlyHandler('web::search'),
  )
}
