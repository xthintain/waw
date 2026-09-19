/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// web-agent 会话 worktree 持久化：每 chat 一个小 JSON（`{userDataPath}/webagent/session/<hash>.worktree.json`）。
// 行的内容 = `{ "worktree": "<fsPath>" }`。
// 目的：host 的 `_restoreSessionState` 用 provider getChatMetadata 的 `workingDirectories`
// 重建会话 state（agentService.ts:5651），而该值跨重启只来自内存 `_chatWorktrees`——
// 重启后为空 → 后续 sendMessage 拿不到 worktree → 子进程 fallback 主仓库根（文件落错目录）。
// 首轮发送时（sendMessage 收到 host 解析的 worktree）写盘，getChatMetadata 内存 miss 时读回。
// 与 config / history 同属 `webagent/` 目录，三端共享同一 userDataPath 定位。
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from '../../../base/common/path.js';
import type { INativeEnvironmentService } from '../../environment/common/environment.js';
import { chatKeyHash } from './webAgentHistory.js';

/** 单 chat 的 worktree 索引文件路径。`chatKey` 是 chat URI 的 toString()。 */
export function webAgentWorktreeFile(environmentService: INativeEnvironmentService, chatKey: string): string {
	return join(environmentService.userDataPath, 'webagent', 'session', `${chatKeyHash(chatKey)}.worktree.json`);
}

/** 写单 chat 的 worktree（首轮发送时由 sendMessage 调用）。失败静默——内存态仍可用。 */
export function writeWebAgentWorktree(file: string, worktreePath: string): void {
	try {
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, JSON.stringify({ worktree: worktreePath }), 'utf8');
	} catch {
		// 写盘失败不阻塞对话；重启后该会话回退主仓库根（仅影响 worktree 定位）。
	}
}

/** 读单 chat 的 worktree fsPath。文件缺失/损坏 → undefined。 */
export function loadWebAgentWorktree(file: string): string | undefined {
	try {
		const parsed = JSON.parse(readFileSync(file, 'utf8')) as { worktree?: unknown };
		return typeof parsed.worktree === 'string' && parsed.worktree ? parsed.worktree : undefined;
	} catch {
		return undefined;
	}
}

/** 清空单 chat 的 worktree 索引（disposeChat/releaseChat 时调用）。文件不存在则忽略。 */
export function clearWebAgentWorktree(file: string): void {
	try {
		writeFileSync(file, '', 'utf8');
	} catch {
		// 忽略：清空失败不影响主流程。
	}
}
