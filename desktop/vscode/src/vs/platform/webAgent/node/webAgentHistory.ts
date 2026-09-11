/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// web-agent 会话历史持久化：每 chat 一条 JSONL（`{userDataPath}/webagent/history/<chatKey>.jsonl`）。
// 行的形状 = `_sessionHistory` 的单条：`{ "role": "user"|"assistant", "content": "..." }`。
// 目的：让多轮 sendMessage 喂给子进程（AgentRunner history 参数）的 LLM 上下文跨重启不丢——
// 与 config（webAgentConfig.ts）同属 `webagent/` 目录，三端共享同一 userDataPath 定位。
// 只负责 fs 读写，不涉足 vscode Turn 构造（那是 webAgent.ts 的 getMessages 职责）。
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from '../../../base/common/path.js';
import type { INativeEnvironmentService } from '../../environment/common/environment.js';

/** `_sessionHistory` 单条（user/assistant 文本轮，与 webAgent.ts 的 Map 值同形状）。 */
export interface WebAgentHistoryEntry {
	role: 'user' | 'assistant';
	content: string;
}

/**
 * 历史目录：`{userDataPath}/webagent/history`。
 * 必须与 webAgentConfig.ts 用同一 userDataPath，保证两进程（agent host / workbench）
 * 定位到同一磁盘根。environmentService 缺失时回退 `{os.homedir()}/.webagent/history`。
 */
export function webAgentHistoryDir(environmentService?: INativeEnvironmentService): string {
	if (environmentService?.userDataPath) {
		return join(environmentService.userDataPath, 'webagent', 'history');
	}
	return join(process.env.USERPROFILE ?? process.env.HOME ?? '.', '.webagent', 'history');
}

/**
 * 单 chat 的历史文件路径。`chatKey` 是 chat URI 的 toString()。
 * chat URI 是长串，直接作文件名会超限/含非法字符，故对 key 做简单哈希（版本标签 + 哈希）。
 */
export function webAgentHistoryFile(environmentService: INativeEnvironmentService, chatKey: string): string {
	return join(webAgentHistoryDir(environmentService), `${chatKeyHash(chatKey)}.jsonl`);
}

/** chatKey → 稳定文件名片段（FNV-1a 16 进制 8 位），避免长 URI/非法字符作文件名。 */
export function chatKeyHash(input: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < input.length; i++) {
		hash ^= input.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(16).padStart(8, '0');
}

/** 读单 chat 历史（JSONL）。文件缺失/损坏 → 空数组。 */
export function loadWebAgentHistory(file: string): WebAgentHistoryEntry[] {
	let raw: string;
	try {
		raw = readFileSync(file, 'utf8');
	} catch {
		return [];
	}
	const entries: WebAgentHistoryEntry[] = [];
	for (const line of raw.split('\n')) {
		const item = line.trim();
		if (!item) {
			continue;
		}
		try {
			const parsed = JSON.parse(item) as Partial<WebAgentHistoryEntry>;
			if ((parsed.role === 'user' || parsed.role === 'assistant') && typeof parsed.content === 'string') {
				entries.push({ role: parsed.role, content: parsed.content });
			}
		} catch {
			// 单行损坏跳过，不影响其余行。
		}
	}
	return entries;
}

/** 追加写单 chat 历史（每条一行 JSON）。首次写自动建目录。调用方传「本轮新增」的增量。 */
export function appendWebAgentHistory(file: string, entries: readonly WebAgentHistoryEntry[]): void {
	if (entries.length === 0) {
		return;
	}
	try {
		mkdirSync(dirname(file), { recursive: true });
		appendFileSync(file, `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`, 'utf8');
	} catch {
		// 写盘失败不阻塞对话；历史在内存 Map 仍可用（进程级）,重启则回到文件里已有的部分。
	}
}

/** 清空单 chat 历史（disposeChat 时调用）。文件不存在则忽略。 */
export function clearWebAgentHistory(file: string): void {
	try {
		writeFileSync(file, '', 'utf8');
	} catch {
		// 忽略：清空失败不影响主流程。
	}
}
