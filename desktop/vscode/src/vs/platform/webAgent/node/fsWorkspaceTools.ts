/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// 工作区文件工具（本机 fs 部分）：fs::read_file / fs::write_file / fs::stat_path。
// 语义 1:1 迁自 web-agent services/agent-service/src/business/tools/workspace-fs.tools.ts +
// workloads/resolve-execution-roots.ts 中的 resolvePathAgainstRoots。
//
// 适配说明（去 DB / 去远端 / 去设置服务）：
//   - 移除远端 RPC 分支：fs 工具现只做「本机 + writableRoots 围栏」，远端由波2 用
//     web-agent 的 SshRemoteService 补上（tools 层签名已保留 remoteTargetId 判断点）。
//   - 移除 WorkspaceSettingsService 注入：workspace primary root 改为从 ToolContext
//     （sandboxRoot ?? writableRoots[0]）解析，DRY 且便于测试。
//   - 路径围栏改为分隔符无关比较（Windows 反斜杠 vs 原版 Linux 正斜杠）。
//   - remove layerLogger，改为可选 logger（见 common/miscTools.ts 的 MinimalLogger）。
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { dirname } from 'path';
import type { CallToolResult, ToolContext, ToolDefinition, ToolHandler } from '../common/toolContract.js';
import { textResult } from '../common/toolContract.js';

// ===========================================================================
// 路径围栏解析（迁自 resolve-execution-roots.ts，纯逻辑、无 io）
// ===========================================================================
import { isAbsolute, normalize, resolve } from 'path';

function normalizeRootPath(raw: string): string {
	return normalize(resolve(raw.trim()));
}

const IS_WINDOWS = process.platform === 'win32';

function isPathInsideRoot(root: string, candidate: string): boolean {
	// Windows 下 path.normalize/resolve 返回反斜杠路径，不能假定分隔符为 '/'（原版在
	// Linux 上恰好成立，Windows 会误拒所有内部路径）。统一转 '/' 再做前缀比较。
	//
	// NTFS 不区分大小写，而模型经常把小写盘符/目录名回填（`c:/users/...`）；只折叠
	// 大小写用于比较，返回给调用方的仍是 resolve 后的真实路径。
	const r = compareKey(root);
	const c = compareKey(candidate);
	const prefix = r.endsWith('/') ? r : `${r}/`;
	return c === r || c.startsWith(prefix);
}

function normalizeSeps(p: string): string {
	return p.replace(/\\/g, '/');
}

function compareKey(p: string): string {
	const normalized = normalizeSeps(p);
	return IS_WINDOWS ? normalized.toLowerCase() : normalized;
}

function isPathInsideAnyRoot(roots: string[], candidate: string): boolean {
	const c = normalizeRootPath(candidate);
	return roots.some((root) => isPathInsideRoot(normalizeRootPath(root), c));
}

export function resolvePathAgainstRoots(
	roots: string[],
	primaryRoot: string,
	raw: string,
): { ok: true; path: string } | { ok: false; error: string } {
	const trimmed = raw.trim();
	if (!trimmed) return { ok: false, error: 'path required' };
	const base = normalizeRootPath(primaryRoot);
	const resolved = isAbsolute(trimmed)
		? normalizeRootPath(trimmed)
		: normalizeRootPath(resolve(base, trimmed));
	const normalizedRoots = roots.map(normalizeRootPath);
	if (!isPathInsideAnyRoot(normalizedRoots, resolved)) {
		const error = `path outside writable roots: ${resolved} (roots=${normalizedRoots.join(',')})`;
		return { ok: false, error };
	}
	return { ok: true, path: resolved };
}

/** 从 ToolContext 解析本机 writable roots。 */
function localRoots(ctx: ToolContext): { primary: string; roots: string[] } {
	if (ctx.remoteWorkspaceRoot) {
		return { primary: ctx.remoteWorkspaceRoot, roots: [ctx.remoteWorkspaceRoot] };
	}
	const primary = ctx.sandboxRoot ?? (ctx.writableRoots?.[0] ?? '');
	const roots = ctx.writableRoots && ctx.writableRoots.length > 0 ? ctx.writableRoots : [primary];
	return { primary, roots };
}

// ===========================================================================
// 工具定义
// ===========================================================================
export const readFileTool: ToolDefinition = {
	name: 'fs::read_file',
	description:
		'读取工作区内文件全文。会话绑定远程目标时走远端 RPC，否则本机（可多 root）。相对路径相对 primary 根。',
	inputSchema: {
		type: 'object',
		properties: {
			path: { type: 'string', description: '文件路径（相对或绝对，须在可写根内）' },
		},
		required: ['path'],
	},
	usage: '读取文件全文；相对路径相对 primary 根。',
	source: 'builtin',
};

export const writeFileTool: ToolDefinition = {
	name: 'fs::write_file',
	description:
		'写入工作区内文件（默认创建父目录）。会话绑定远程目标时走远端 RPC，否则本机（可多 root）。',
	inputSchema: {
		type: 'object',
		properties: {
			path: { type: 'string' },
			content: { type: 'string' },
			mkdir: { type: 'boolean', description: '是否创建父目录，默认 true' },
		},
		required: ['path', 'content'],
	},
	usage: '写入文件（默认创建父目录）。内容给原始文本（真实换行/引号），勿自写转义序列。',
	source: 'builtin',
};

export const statPathTool: ToolDefinition = {
	name: 'fs::stat_path',
	description:
		'对工作区内路径做 stat（size/isDir/mode/modTime）。远程会话走远端 RPC，否则本机（可多 root）。',
	inputSchema: {
		type: 'object',
		properties: {
			path: { type: 'string' },
		},
		required: ['path'],
	},
	usage: '对路径做 stat（size/isDir/mode/modTime）。',
	source: 'builtin',
};

export const WORKSPACE_FS_TOOL_DEFINITIONS: ToolDefinition[] = [
	readFileTool,
	writeFileTool,
	statPathTool,
];

// ===========================================================================
// handlers（每个工具一个独立创建函数，签名统一：ToolHandler）
// ===========================================================================
export function createReadFileHandler(): ToolHandler {
	return async (args, ctx): Promise<CallToolResult> => {
		const pathRaw = String((args as Record<string, unknown>).path ?? '');
		const { primary, roots } = localRoots(ctx);
		const resolved = resolvePathAgainstRoots(roots, primary, pathRaw);
		if (!resolved.ok) {
			return textResult({ error: resolved.error }, true);
		}
		try {
			const content = readFileSync(resolved.path, 'utf8');
			return textResult({ path: resolved.path, content });
		} catch (err) {
			return textResult(
				{ error: err instanceof Error ? err.message : String(err), path: resolved.path },
				true,
			);
		}
	};
}

export function createWriteFileHandler(): ToolHandler {
	return async (args, ctx): Promise<CallToolResult> => {
		const pathRaw = String((args as Record<string, unknown>).path ?? '');
		const content = String((args as Record<string, unknown>).content ?? '');
		const mkdir = (args as Record<string, unknown>).mkdir !== false;
		const { primary, roots } = localRoots(ctx);
		const resolved = resolvePathAgainstRoots(roots, primary, pathRaw);
		if (!resolved.ok) {
			return textResult({ error: resolved.error }, true);
		}
		try {
			if (mkdir) mkdirSync(dirname(resolved.path), { recursive: true });
			writeFileSync(resolved.path, content, 'utf8');
			return textResult({ path: resolved.path, bytes: Buffer.byteLength(content, 'utf8') });
		} catch (err) {
			return textResult(
				{ error: err instanceof Error ? err.message : String(err), path: resolved.path },
				true,
			);
		}
	};
}

export function createStatPathHandler(): ToolHandler {
	return async (args, ctx): Promise<CallToolResult> => {
		const pathRaw = String((args as Record<string, unknown>).path ?? '');
		const { primary, roots } = localRoots(ctx);
		const resolved = resolvePathAgainstRoots(roots, primary, pathRaw);
		if (!resolved.ok) {
			return textResult({ error: resolved.error }, true);
		}
		try {
			const st = statSync(resolved.path);
			return textResult({
				path: resolved.path,
				size: st.size,
				isDir: st.isDirectory(),
				mode: st.mode.toString(8),
				modTime: st.mtime.toISOString(),
			});
		} catch (err) {
			return textResult(
				{ error: err instanceof Error ? err.message : String(err), path: resolved.path },
				true,
			);
		}
	};
}
