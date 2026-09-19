/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// web 族工具：
//   - web::fetch  （http-fetch）
//   - web::search （web-search，本地 searxng JSON API）
//
// 语义 1:1 迁自 web-agent services/agent-service/src/business/tools/
//   - http-fetch.tool.ts
//   - web-search.tool.ts
//
// 适配说明（纯函数化）：
//   - web::fetch 原实现经 runShell 调 curl。这里把「执行一次 GET」抽象为注入的
//     HttpFetcher（最小占位见 node/httpClient.ts），handler 只做参数校验 + 结果整形，
//     保持纯函数。波2 可注入 node 版 curl/fetch 实现或 vscode 的 request helper。
//   - web::search 原实现调本地 searxng。这里 searchSearxng 显式接受注入的 fetchImpl
//     + baseUrl（web-agent 原版已这样做，单测可 mock）；handler 纯整形。
import type { CallToolResult, ToolDefinition, ToolHandler } from './toolContract.js';
import { textResult } from './toolContract.js';

// ===========================================================================
// web::fetch
// ===========================================================================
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
};

export const BODY_LIMIT = 2000;

export interface HttpFetchOutcome {
	status: number;
	body: string;
}

/** 抽象一次 GET。实现见 node/httpClient.ts（基于 fetch）供波2 接线。 */
export interface HttpFetcher {
	get(url: string, signal?: AbortSignal, timeoutMs?: number): Promise<HttpFetchOutcome>;
}

export function createHttpFetchHandler(fetcher: HttpFetcher): ToolHandler {
	return async (args, ctx): Promise<CallToolResult> => {
		const url = String((args as Record<string, unknown>).url ?? '').trim();
		if (!url) {
			return textResult('url is required', true);
		}
		try {
			const { status, body } = await fetcher.get(url, ctx.signal, 30_000);
			return textResult(`${String(status)}\n${body.slice(0, BODY_LIMIT)}`);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			return textResult(`fetch failed: ${msg}`, true);
		}
	};
}

// ===========================================================================
// web::search
// ===========================================================================
export function searxngBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
	return env.SEARXNG_URL?.trim() || 'http://127.0.0.1:8888';
}

export interface WebSearchResult {
	title: string;
	url: string;
	content?: string;
}

export interface WebSearchResponse {
	query: string;
	count: number;
	results: WebSearchResult[];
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
};

/** 调 searxng JSON API。fetch 可注入（单测 mock）。 */
export async function searchSearxng(
	query: string,
	opts: {
		limit?: number;
		language?: string;
		fetchImpl?: typeof fetch;
		baseUrl?: string;
	} = {},
): Promise<WebSearchResponse> {
	const fetchImpl = opts.fetchImpl ?? fetch;
	const base = opts.baseUrl ?? searxngBaseUrl();
	const limit = Math.max(1, Math.min(20, opts.limit ?? 6));
	const lang = opts.language ?? 'en';
	const url = `${base}/search?q=${encodeURIComponent(query)}&format=json&language=${encodeURIComponent(lang)}`;
	const res = await fetchImpl(url);
	if (!res.ok) throw new Error(`searxng http ${res.status}`);
	const j = (await res.json()) as {
		query?: string;
		results?: Array<{ title?: string; url?: string; content?: string }>;
	};
	const results: WebSearchResult[] = (j.results ?? [])
		.filter((r) => r.title && r.url)
		.slice(0, limit)
		.map((r) => ({
			title: r.title ?? '',
			url: r.url ?? '',
			content: r.content ? r.content.slice(0, 300) : undefined,
		}));
	return { query: j.query ?? query, count: results.length, results };
}

export function createWebSearchHandler(
	fetchImpl?: typeof fetch,
	baseUrl?: string,
): ToolHandler {
	return async (args, ctx): Promise<CallToolResult> => {
		const query = String((args as Record<string, unknown>).query ?? '').trim();
		if (!query) {
			return textResult({ error: 'query is required' }, true);
		}
		try {
			const resp = await searchSearxng(query, {
				limit: typeof (args as Record<string, unknown>).limit === 'number'
					? Number((args as Record<string, unknown>).limit)
					: undefined,
				language: typeof (args as Record<string, unknown>).language === 'string'
					? String((args as Record<string, unknown>).language)
					: undefined,
				fetchImpl,
				baseUrl,
			});
			if (resp.count === 0) {
				return textResult({ query, count: 0, notice: '无结果，可尝试换关键词或英文' });
			}
			return textResult(resp);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			return textResult(
				{ error: `web_search 失败: ${msg}`, hint: '确认 searxng 已运行（SEARXNG_URL）' },
				true,
			);
		}
	};
}
