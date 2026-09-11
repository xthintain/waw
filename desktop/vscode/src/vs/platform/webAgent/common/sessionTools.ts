/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// session 族工具：
//   - session::set_title       —— 纯逻辑部分（标题规范化 + nudge 文本生成）。
//   - session::search_context  —— 参数解析 + 枚举归一，实检索委托给注入的 SearchService。
// 语义 1:1 迁自 web-agent services/agent-service/src/business/tools/
//   - set-session-title.tool.ts
//   - search-conversation-context.tool.ts
// 把「纯函数/可测逻辑」与「DB/会话存储读写」分离：
//   纯部分（normalizeSessionTitle / isDefaultSessionTitle / buildSessionTitleNudge /
//   parseConversationSearchArgs）在本文件；DB 读写由接口桥用真实 SessionStore 实现注入。
import type { CallToolResult, ToolContext, ToolDefinition, ToolHandler } from './toolContract.js';
import { textResult } from './toolContract.js';

// ===========================================================================
// 纯逻辑：session::set_title 的标题规范化
// ===========================================================================
export const DEFAULT_SESSION_TITLE = '新会话';
export const SESSION_TITLE_MAX_LEN = 40;

export function isDefaultSessionTitle(title: string | undefined | null): boolean {
	const t = (title ?? '').trim();
	return !t || t === DEFAULT_SESSION_TITLE;
}

export function normalizeSessionTitle(raw: unknown): string | { error: string } {
	if (typeof raw !== 'string') return { error: 'title must be a string' };
	const t = raw.replace(/\s+/g, ' ').trim();
	if (!t) return { error: 'title must not be empty' };
	if (t === DEFAULT_SESSION_TITLE) return { error: 'title must not be the default placeholder' };
	return t.slice(0, SESSION_TITLE_MAX_LEN);
}

/** 注入 system：仅当标题仍为默认占位。 */
export function buildSessionTitleNudge(sessionTitle: string | undefined): string | null {
	if (!isDefaultSessionTitle(sessionTitle)) return null;
	return `## 会话标题\n- 当前侧栏标题仍是默认「${DEFAULT_SESSION_TITLE}」。\n- 请在本轮尽早 function-call \`session::set_title\`，用简短中文标题概括用户意图（≤${SESSION_TITLE_MAX_LEN} 字，勿用默认占位名）。\n- 只需设定一次；之后无需重复调用。`;
}

export const setSessionTitleTool: ToolDefinition = {
	name: 'session::set_title',
	description:
		'Set the sidebar title for this chat thread. Call once early in a new conversation when the title is still the default placeholder. Prefer a short Chinese summary of the user intent (≤40 chars).',
	inputSchema: {
		type: 'object',
		properties: {
			title: {
				type: 'string',
				description: 'Short thread title shown in the sidebar (≤40 chars).',
			},
		},
		required: ['title'],
	},
	usage: '侧栏标题仍为默认占位时，本轮尽早调用，用 ≤40 字中文标题概括用户意图；只需一次。',
	source: 'builtin',
};

export interface SessionTitleSink {
	/** 校验会话存在并改名；返回 null 表示成功，返回 string 表示错误信息。 */
	rename(ctx: ToolContext, normalizedTitle: string): Promise<string | null>;
}

/**
 * 构造 session::set_title handler。DB/会话存储读写由 sink 注入（接口桥用真实
 * SessionStore 实现）；本文件只保留纯逻辑与参数校验。
 */
export function createSetSessionTitleHandler(sink: SessionTitleSink): ToolHandler {
	return async (args, ctx): Promise<CallToolResult> => {
		if (!ctx.sessionId || !ctx.userId) {
			return { content: [{ type: 'text', text: 'session context required' }], isError: true };
		}
		const normalized = normalizeSessionTitle((args as Record<string, unknown>).title);
		if (typeof normalized !== 'string') {
			return textResult(normalized.error, true);
		}
		const err = await sink.rename(ctx, normalized);
		if (err) {
			return textResult(err, true);
		}
		return textResult({ ok: true, title: normalized });
	};
}

// ===========================================================================
// session::search_context 的纯逻辑：参数解析与枚举归一
// ===========================================================================
export const searchConversationContextTool: ToolDefinition = {
	name: 'session::search_context',
	description:
		'Search conversation history across sessions from database/memory. Use query terms for keyword match; use filterNotes to record subjective filter intent; use exclude to omit unwanted topics. Returns excerpts with session title, role, and score.',
	inputSchema: {
		type: 'object',
		properties: {
			query: {
				type: 'string',
				description:
					'Keywords to match (space-separated). Translate subjective filters into concrete terms, e.g. "EINVAL ffs_ready kernel".',
			},
			filterNotes: {
				type: 'string',
				description:
					'Optional subjective filter description (echoed in results for audit), e.g. "only debugging threads about USB gadget".',
			},
			exclude: {
				type: 'string',
				description: 'Exclude hits containing these terms (space-separated).',
			},
			sessionId: {
				type: 'string',
				description: 'Limit search to one session owned by the user.',
			},
			scope: {
				type: 'string',
				enum: ['current', 'all'],
				description: 'current = active session only; all = all sessions (default all).',
			},
			includeArchived: {
				type: 'boolean',
				description: 'Include archived sessions when scope=all.',
			},
			source: {
				type: 'string',
				enum: ['ui', 'llm', 'both'],
				description: 'ui = display messages; llm = model feed; both (default).',
			},
			roles: {
				type: 'array',
				items: { type: 'string' },
				description: 'Filter by role: user, assistant, system, tool.',
			},
			matchMode: {
				type: 'string',
				enum: ['all', 'any'],
				description: 'all = every query term must match; any = any term (default any).',
			},
			limit: { type: 'number', description: 'Max hits (default 30, max 100).' },
			maxSessions: {
				type: 'number',
				description: 'Max sessions to scan when scope=all (default 50).',
			},
			since: { type: 'string', description: 'ISO datetime: only messages after this time.' },
			until: { type: 'string', description: 'ISO datetime: only messages before this time.' },
		},
		required: ['query'],
	},
	usage: '跨会话搜索对话历史（数据库/内存）。用关键词匹配，支持过滤/排除，返回带评分摘要。',
	source: 'builtin',
};

export type ConversationSearchScope = 'current' | 'all';
export type ConversationSearchSource = 'ui' | 'llm' | 'both';
export type ConversationMatchMode = 'all' | 'any';

export interface ConversationSearchArgs {
	userId: string;
	query: string;
	filterNotes?: string;
	exclude?: string;
	sessionId?: string;
	currentSessionId?: string;
	scope?: ConversationSearchScope;
	includeArchived?: boolean;
	source?: ConversationSearchSource;
	roles?: string[];
	matchMode?: ConversationMatchMode;
	limit?: number;
	maxSessions?: number;
	since?: string;
	until?: string;
}

export interface ConversationSearchResult {
	hits?: Array<Record<string, unknown>>;
	[key: string]: unknown;
}

export interface ConversationSearchService {
	search(args: ConversationSearchArgs): Promise<ConversationSearchResult>;
}

function parseEnum<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
	const s = String(value ?? '').trim();
	return allowed.includes(s as T) ? (s as T) : undefined;
}

/** 把工具 args 解析成 ConversationSearchArgs；含 userId/query 前置校验。 */
export function parseConversationSearchArgs(
	args: unknown,
	ctx: ToolContext,
):
	| { ok: true; args: ConversationSearchArgs }
	| { ok: false; error: string } {
	const userId = ctx.userId;
	if (!userId) {
		return { ok: false, error: 'user context required' };
	}
	const query = String((args as Record<string, unknown>).query ?? '').trim();
	if (!query) {
		return { ok: false, error: 'query is required' };
	}
	return {
		ok: true,
		args: {
			userId,
			query,
			filterNotes: (args as Record<string, unknown>).filterNotes
				? String((args as Record<string, unknown>).filterNotes)
				: undefined,
			exclude: (args as Record<string, unknown>).exclude
				? String((args as Record<string, unknown>).exclude)
				: undefined,
			sessionId: (args as Record<string, unknown>).sessionId
				? String((args as Record<string, unknown>).sessionId)
				: undefined,
			currentSessionId: ctx.sessionId,
			scope: parseEnum<ConversationSearchScope>(
				(args as Record<string, unknown>).scope,
				['current', 'all'],
			),
			includeArchived: (args as Record<string, unknown>).includeArchived === true,
			source: parseEnum<ConversationSearchSource>(
				(args as Record<string, unknown>).source,
				['ui', 'llm', 'both'],
			),
			roles: Array.isArray((args as Record<string, unknown>).roles)
				? ((args as Record<string, unknown>).roles as unknown[]).map(String)
				: undefined,
			matchMode: parseEnum<ConversationMatchMode>(
				(args as Record<string, unknown>).matchMode,
				['all', 'any'],
			),
			limit: (args as Record<string, unknown>).limit !== undefined
				? Number((args as Record<string, unknown>).limit)
				: undefined,
			maxSessions: (args as Record<string, unknown>).maxSessions !== undefined
				? Number((args as Record<string, unknown>).maxSessions)
				: undefined,
			since: (args as Record<string, unknown>).since
				? String((args as Record<string, unknown>).since)
				: undefined,
			until: (args as Record<string, unknown>).until
				? String((args as Record<string, unknown>).until)
				: undefined,
		},
	};
}

/** 构造 session::search_context handler。检索由注入的 service 完成。 */
export function createSearchConversationContextHandler(
	search: ConversationSearchService,
): ToolHandler {
	return async (args, ctx): Promise<CallToolResult> => {
		const parsed = parseConversationSearchArgs(args, ctx);
		if (!parsed.ok) {
			return textResult(parsed.error, true);
		}
		try {
			const result = await search.search(parsed.args);
			return textResult(result);
		} catch (err) {
			return textResult(err instanceof Error ? err.message : String(err), true);
		}
	};
}
