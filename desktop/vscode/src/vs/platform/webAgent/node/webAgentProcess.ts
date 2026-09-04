/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// web-agent 子进程桥：spawn services/agent-service/src/cli/stdin-server 的编译产物，
// 经 stdio JSON-RPC 驱动 web-agent 的 AgentRunner。与 web-agent 侧进程协议一一对应：
//   请求 { id, method: 'run'|'abort'|'hitl_response'|'ping'|'list_tools', params }
//   响应 { id, result?, error? }
//   推送 { method: 'event', params: WebAgentChildEvent }
// stdout 只承载 JSON 帧；pino 日志走了进程内 LOG_DEST=stderr。
//
// 生命周期：构造时惰性 spawn（首个 run 才拉起）；dispose() 关闭 stdin、杀进程。
// run() 期间再次 run 视为并发重入——当前约定在【子进程侧】用单个 AbortController
// 保证同一时刻只有一个活跃 run（后 run 会先 abort 前 run）。见 stdin-server 注释。
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { createInterface } from 'node:readline';
import { Disposable } from '../../../base/common/lifecycle.js';
import { Emitter, type Event } from '../../../base/common/event.js';
import { removeAnsiEscapeCodes } from '../../../base/common/strings.js';

/**
 * web-agent 子进程产出的流式事件。复刻自 @waw/shared-types 的 AgentStreamEvent 子集
 * （vscode 侧无该包运行时依赖，只取接口线消费的最小形状）。
 */
export type WebAgentChildEvent =
	| { type: 'token'; text: string; requestId: string }
	| { type: 'thinking'; text: string; requestId: string }
	| { type: 'tool_call'; tool: string; args: unknown; callId: string; requestId: string }
	| { type: 'tool_result'; callId: string; result: unknown; requestId: string }
	| { type: 'human_in_the_loop'; prompt: string; callId: string; requestId: string; kind: string }
	| { type: 'done'; requestId: string }
	| { type: 'error'; message: string; requestId: string }
	| { type: 'interrupted'; requestId: string; sessionId: string; reason: string };

/**
 * 子进程 JSON-RPC 请求（vscode 侧定义，字段与 stdin-server 的 StdinRequest 对应）。
 */
interface ChildRequest {
	readonly id: number;
	readonly method: 'run' | 'abort' | 'hitl_response' | 'ping' | 'list_tools';
	readonly params: Record<string, unknown>;
}

/** 子进程上报的内置工具目录项（复刻 @waw/shared-types 的 ToolDefinition 子集）。 */
export interface WebAgentToolInfo {
	readonly name: string;
	readonly description?: string;
	readonly category?: string;
}

export interface WebAgentProcessOptions {
	readonly command: string;
	readonly args?: readonly string[];
	/** 子进程 cwd；未给则继承 vscode 进程 cwd。 */
	readonly cwd?: string;
	readonly env?: NodeJS.ProcessEnv;
	readonly log?: (message: string) => void;
}

export interface WebAgentRunOptions {
	readonly input: string;
	readonly requestId?: string;
	readonly sessionId?: string;
	/** 用户隔离标识（GitHub accountName 派生），子进程据此隔离会话。 */
	readonly userId?: string;
	/** 会话历史（LlmMessage[]），未给则新开空历史。 */
	readonly history?: unknown[];
	readonly maxRounds?: number;
}

const STDIN_SERVER_JS = 'services/agent-service/dist/cli/stdin-server.js';

export class WebAgentProcess extends Disposable {
	private readonly _onDidEvent = this._register(new Emitter<WebAgentChildEvent>());
	/** 子进程产出的 web-agent 流式事件。 */
	readonly onDidEvent: Event<WebAgentChildEvent> = this._onDidEvent.event;

	private readonly _onDidExit = this._register(new Emitter<{ code: number | null; signal: NodeJS.Signals | null }>());
	readonly onDidExit: Event<{ code: number | null; signal: NodeJS.Signals | null }> = this._onDidExit.event;

	private readonly _onDidStderrLine = this._register(new Emitter<string>());
	/** 子进程 stderr 逐行（去 ANSI 转义、trimEnd）。调用方（如 webAgent.ts）汇入 vscode 日志。 */
	readonly onDidStderrLine: Event<string> = this._onDidStderrLine.event;

	private child: ChildProcessWithoutNullStreams | undefined;
	private readonly pending = new Map<number, (result: unknown) => void>();
	private readonly log: (message: string) => void;
	private nextId = 1;

	constructor(private readonly options: WebAgentProcessOptions) {
		super();
		this.log = options.log ?? (() => {});
	}

	private ensureChild(): ChildProcessWithoutNullStreams {
		if (this.child) {
			return this.child;
		}
		const env = { ...process.env, LOG_DEST: 'stderr', ...this.options.env };
		const child = spawn(this.options.command, [...(this.options.args ?? DEFAULT_ARGS)], {
			cwd: this.options.cwd,
			env,
			stdio: ['pipe', 'pipe', 'pipe'],
		});
		this.child = child;

		child.on('error', err => {
			this.log(`[webAgentProcess] child error: ${err.message}`);
		});
		child.on('exit', (code, signal) => {
			this.child = undefined;
			for (const reject of this.pending.values()) {
				reject(new Error(`web-agent child exited (${code}${signal ? `, ${signal}` : ''})`));
			}
			this.pending.clear();
			this._onDidExit.fire({ code, signal });
		});

		const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
		rl.on('line', line => {
			const trimmed = line.trim();
			if (!trimmed) {
				return;
			}
			let frame: { id?: number; method?: string; result?: unknown; error?: string; params?: unknown };
			try {
				frame = JSON.parse(trimmed) as { id?: number; method?: string; result?: unknown; error?: string; params?: unknown };
			} catch {
				this.log(`[webAgentProcess] bad stdout frame: ${trimmed.slice(0, 120)}`);
				return;
			}
			if (frame.method === 'event' && frame.params) {
				this._onDidEvent.fire(frame.params as WebAgentChildEvent);
				return;
			}
			if (typeof frame.id === 'number') {
				const resolve = this.pending.get(frame.id);
				if (resolve) {
					this.pending.delete(frame.id);
					if (frame.error) {
						resolve(new Error(frame.error));
					} else {
						resolve(frame.result);
					}
				}
			}
		});

		// stderr 逐行转发（供 vscode 日志统一）。pino 行以 \n 结尾，但安 si 流可能被
		// 拆包，所以用残留缓冲拼行：遇到完整行才发，进程退出把残留也刷出。
		let stderrRest: string | undefined;
		const onStderrData = (data: Buffer): void => {
			const text = removeAnsiEscapeCodes((stderrRest ?? '') + data.toString());
			stderrRest = undefined;
			const lines = text.split(/\r?\n/);
			stderrRest = lines.pop();
			for (const line of lines) {
				const clean = line.trimEnd();
				if (clean) {
					this._onDidStderrLine.fire(clean);
				}
			}
		};
		if (child.stderr) {
			child.stderr.on('data', onStderrData);
			child.on('exit', () => {
				if (stderrRest?.trimEnd()) {
					this._onDidStderrLine.fire(stderrRest.trimEnd());
				}
			});
		}

		// stdout 意外关闭不该留下僵尸 pending；进程退出会触发 pending 全 reject。
		return child;
	}

	private send(id: number, method: ChildRequest['method'], params: Record<string, unknown>): void {
		const child = this.ensureChild();
		const frame: ChildRequest = { id, method, params };
		child.stdin.write(`${JSON.stringify(frame)}\n`);
	}


	/**
	 * 跑一次 web-agent turn，将流式事件逐帧推到 {@link onDidEvent}，
	 * 完成（done）或出错后 resolve 响应帧。
	 */
	async run(options: WebAgentRunOptions): Promise<{ events: number }> {
		const id = this.nextId++;
		const response = await new Promise<unknown>((resolve, reject) => {
			this.pending.set(id, resolve);
			// 若子进程中途退出，pending 会被 exit handler 清空（见 ensureChild）。
			this.send(id, 'run', {
				input: options.input,
				...(options.requestId ? { requestId: options.requestId } : {}),
				...(options.sessionId ? { sessionId: options.sessionId } : {}),
				...(options.userId ? { userId: options.userId } : {}),
				...(options.history ? { history: options.history } : {}),
				...(options.maxRounds ? { maxRounds: options.maxRounds } : {}),
			} satisfies Record<string, unknown>);
		});
		return (response ?? {}) as { events: number };
	}

	async abort(): Promise<void> {
		if (!this.child) {
			return;
		}
		const id = this.nextId++;
		// abort 不等待响应（stdin-server 处理 abort 即 abort 当前 run）。
		this.send(id, 'abort', {});
	}

	/** 回复 HITL 审批/提问（callId + response）。fire-and-forget：stdin-server 用它解锁挂起的 onHtl。 */
	hitlResponse(callId: string, response: string): void {
		if (!this.child) {
			return;
		}
		const id = this.nextId++;
		// 不等待响应：stdin-server 处理 hitl_response 即 resolve 对应 pendingHitl。
		this.send(id, 'hitl_response', { callId, response });
	}

	async ping(): Promise<boolean> {
		if (!this.child) {
			return false;
		}
		const id = this.nextId++;
		try {
			const result = await new Promise<unknown>((resolve) => {
				this.pending.set(id, resolve);
				// send 抛错（child 已死）会经 exit handler 清空 pending；这里 resolve 兜底，
				// 若 send 抛错则外层 catch 收尾，返回 false。
				try {
					this.send(id, 'ping', {});
				} catch {
					this.pending.delete(id);
					resolve(undefined);
				}
			});
			return result === 'pong';
		} catch {
			return false;
		}
	}

	/** 向子进程拉取内置工具目录（name/description/category）。子进程未拉起则惰性拉起（send 内 ensureChild）。 */
	async listTools(): Promise<readonly WebAgentToolInfo[]> {
		const id = this.nextId++;
		try {
			const result = await new Promise<unknown>((resolve, reject) => {
				this.pending.set(id, resolve);
				try {
					this.send(id, 'list_tools', {});
				} catch (err) {
					this.pending.delete(id);
					reject(err);
				}
			});
			const payload = (result ?? {}) as { ok?: boolean; tools?: readonly WebAgentToolInfo[] };
			return payload.ok ? (payload.tools ?? []) : [];
		} catch {
			return [];
		}
	}

	override dispose(): void {
		if (this.child) {
			this.child.stdin.end();
			void this.child.kill('SIGKILL');
			// child 'exit' handler 会清 pending 并 fire onDidExit。
			this.child = undefined;
		}
		super.dispose();
	}
}

const DEFAULT_ARGS = [STDIN_SERVER_JS];
