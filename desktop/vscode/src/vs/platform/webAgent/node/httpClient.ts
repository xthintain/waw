/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// web::fetch 的最小占位适配（node 侧）：
// web-agent 原版经 runShell 调 curl（-sS -L --max-time 30，支持 cgroup/systemd slice）。
// 这里用 node fetch + AbortSignal.timeout 提供等价的「GET + 跟随重定向 + 超时 + 状态码」，
// 供接口桥（波2）把 curl 语义替换为 vscode 可用的请求 helper 时参考。
import type { HttpFetcher, HttpFetchOutcome } from '../common/webTools.js';

export const DEFAULT_TIMEOUT_MS = 30_000;

/** 基于 node fetch 的 HttpFetcher。默认跟随重定向、30s 超时。 */
export const fetchBasedHttpFetcher: HttpFetcher = {
	async get(url, signal?, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<HttpFetchOutcome> {
		// 组合外部 signal 与超时。
		const controller = new AbortController();
		const onAbort = () => controller.abort();
		signal?.addEventListener('abort', onAbort);
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		try {
			const res = await fetch(url, { redirect: 'follow', signal: controller.signal });
			const body = await res.text();
			return { status: res.status, body };
		} finally {
			clearTimeout(timer);
			signal?.removeEventListener('abort', onAbort);
		}
	},
};
