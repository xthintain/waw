/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { Event } from '../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { WebAgentProcess } from '../../node/webAgentProcess.js';

/**
 * 内存 fake child：stdin/stdout/stderr 用 PassThrough 对，模拟 stdin-server
 * 的 JSON-RPC 行为——stdin 每收到一帧就回写一帧响应（autoRespond=true 时）；
 * stdin.end() 后异步发 exit（模拟 stdin-server `rl.on('close') → process.exit(0)`）。
 */
class FakeChild extends EventEmitter {
	readonly stdin = new PassThrough();
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	signalReceived: NodeJS.Signals | undefined;
	exitEmitted = false;

	constructor(autoRespond: boolean) {
		super();
		// 恒挂 data 监听：让 stdin 处于 flowing 态，.end() 之后 'end' 事件才会触发
		// （PassThrough 没人消费时不会到 EOF）。
		let rest = '';
		this.stdin.on('data', (chunk: Buffer) => {
			if (!autoRespond) {
				return;
			}
			rest += chunk.toString();
			const lines = rest.split(/\r?\n/);
			rest = lines.pop() ?? '';
			for (const line of lines) {
				if (!line.trim()) {
					continue;
				}
				const frame = JSON.parse(line) as { id?: number };
				this.stdout.write(`${JSON.stringify({ id: frame.id, result: null })}\n`);
			}
		});
		this.stdin.on('end', () => {
			// 模拟 stdin-server 读侧 close 后的优雅退出（异步，让调用方先观察到 end）。
			setImmediate(() => this.emitExit(0, null));
		});
	}

	emitError(error: Error): void {
		this.emit('error', error);
	}

	emitExit(code: number | null, signal: NodeJS.Signals | null | undefined): void {
		if (this.exitEmitted) {
			return;
		}
		this.exitEmitted = true;
		this.emit('exit', code, signal);
	}

	kill(signal?: NodeJS.Signals): boolean {
		this.signalReceived = signal;
		// 真实子进程被 kill 会以 signal 退出；同步模拟（emitExit 防重放，stdin end 的
		// 优雅退出 setImmediate 会随后落空）。
		this.emitExit(null, signal);
		return true;
	}
}

function toChildProcess(fake: FakeChild): ChildProcessWithoutNullStreams {
	return fake as unknown as ChildProcessWithoutNullStreams;
}

function createProcess(
	options: { idleTimeoutMs?: number; autoRespond?: boolean } = {},
): { process: WebAgentProcess; children: FakeChild[] } {
	const children: FakeChild[] = [];
	const spawnFn = ((_command: string, _args: readonly string[], _options: object) => {
		const child = new FakeChild(options.autoRespond ?? true);
		children.push(child);
		return toChildProcess(child);
	}) as unknown as typeof spawn;
	const process = new WebAgentProcess({
		command: 'node',
		args: ['stdin-server.js'],
		spawnFn,
		idleTimeoutMs: options.idleTimeoutMs ?? 60_000,
	});
	return { process, children };
}

suite('WebAgentProcess', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function sleep(ms: number): Promise<void> {
		return new Promise(resolve => setTimeout(resolve, ms));
	}

	test('does not spawn until the first request', async () => {
		const { process, children } = createProcess();
		disposables.add(process);

		assert.deepStrictEqual(children.length, 0);
		await process.listTools();
		assert.deepStrictEqual(children.length, 1);
	});

	test('stops the child gracefully after the idle timeout and respawns on next use', async () => {
		const { process, children } = createProcess({ idleTimeoutMs: 60 });
		disposables.add(process);

		await process.listTools();
		assert.deepStrictEqual(children.length, 1);
		const firstChild = children[0];

		const exited = Event.toPromise(process.onDidExit);
		await sleep(150);

		assert.deepStrictEqual({
			firstChildExited: firstChild.exitEmitted,
			exitedWithCode: await Promise.race([exited.then(e => e.code), sleep(100).then(() => null)]),
			spawnCount: children.length,
		}, {
			firstChildExited: true,
			exitedWithCode: 0,
			spawnCount: 1,
		});

		// 下次使用重新拉起全新子进程。
		await process.listTools();
		assert.deepStrictEqual(children.length, 2);
		assert.deepStrictEqual(children[1].exitEmitted, false);
	});

	test('rejects pending requests when the child fails before exit', async () => {
		// Windows spawn ENOENT emits 'error' (and 'close') but never 'exit'; the
		// dead child must not stay cached or every later request hangs.
		const { process, children } = createProcess({ idleTimeoutMs: 0, autoRespond: false });
		disposables.add(process);

		const request = process.listTools();
		await Promise.resolve();
		const failure = request.then(
			() => 'resolved',
			(err: Error) => err.message,
		);
		children[0].emitError(new Error('spawn ENOENT'));
		assert.deepStrictEqual(await failure, 'spawn ENOENT');
	});

	test('does not stop while a run is in flight', async () => {
		const { process, children } = createProcess({ idleTimeoutMs: 60, autoRespond: false });
		disposables.add(process);

		const runPromise = process.run({ input: 'hello' });
		await Promise.resolve();
		assert.deepStrictEqual(children.length, 1);
		const child = children[0];

		await sleep(150);
		assert.deepStrictEqual({
			childExited: child.exitEmitted,
			runSettled: await Promise.race([runPromise.then(() => true).catch(() => true), sleep(0).then(() => false)]),
		}, {
			childExited: false,
			runSettled: false,
		});

		// 完成 run 后重新武装空闲计时器。
		child.stdout.write(`${JSON.stringify({ id: 1, result: { events: 0 } })}\n`);
		await runPromise;
		await sleep(150);
		assert.deepStrictEqual(child.exitEmitted, true);
	});

	test('idleTimeoutMs 0 disables the idle shutdown', async () => {
		const { process, children } = createProcess({ idleTimeoutMs: 0 });
		disposables.add(process);

		await process.listTools();
		await sleep(100);
		assert.deepStrictEqual({
			childExited: children[0].exitEmitted,
			spawnCount: children.length,
		}, {
			childExited: false,
			spawnCount: 1,
		});
	});

	test('dispose clears idle timers and kills the child', async () => {
		// idleTimeoutMs 0：隔离 dispose 行为，避免空闲回收先于 dispose 触发。
		const { process, children } = createProcess({ idleTimeoutMs: 0, autoRespond: false });
		disposables.add(process);

		void process.listTools().catch(() => { });
		await Promise.resolve();
		assert.deepStrictEqual(children.length, 1);
		const child = children[0];

		process.dispose();

		// dispose 走 SIGKILL 路径：kill 同步模拟 signal 退出。
		assert.deepStrictEqual({
			childExited: child.exitEmitted,
			signal: child.signalReceived,
		}, {
			childExited: true,
			signal: 'SIGKILL',
		});
	});
});
