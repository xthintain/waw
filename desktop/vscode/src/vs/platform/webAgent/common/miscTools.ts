/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// misc 族工具：echo / calc / now。纯函数、零外部依赖、无副作用。
// 语义 1:1 迁自 web-agent services/agent-service/src/business/tools/
//   - echo.tool.ts       (misc::echo)
//   - calculator.tool.ts (misc::calc)
//   - datetime.tool.ts   (misc::now)
// 去掉了 Nest 装饰器与 layerLogger 注入：logger 改为可选的 ILogService，缺省为 no-op。
import type { CallToolResult, ToolDefinition, ToolHandler } from './toolContract.js';

export interface MinimalLogger {
	info?(obj: unknown, msg?: string): void;
	warn?(obj: unknown, msg?: string): void;
	error?(obj: unknown, msg?: string): void;
	debug?(obj: unknown, msg?: string): void;
}

const NOOP: MinimalLogger = {};

function loggerOf(log?: MinimalLogger | null): MinimalLogger {
	return log ?? NOOP;
}

// ---------------------------------------------------------------------------
// misc::echo
// ---------------------------------------------------------------------------
export const echoTool: ToolDefinition = {
	name: 'misc::echo',
	description: '原样返回输入文本，用于验证工具链路是否通畅',
	inputSchema: {
		type: 'object',
		properties: { text: { type: 'string', description: '要原样返回的文本' } },
		required: ['text'],
	},
	usage: '原样返回输入文本，用于验证工具链路是否通畅。',
	source: 'builtin',
};

export function createEchoHandler(log?: MinimalLogger | null): ToolHandler {
	const l = loggerOf(log);
	return async (args, ctx): Promise<CallToolResult> => {
		const text = String((args as { text?: unknown } | null | undefined)?.text ?? '');
		l.info?.({ requestId: ctx.requestId, event: 'echo.start', len: text.length }, 'misc::echo start');
		return { content: [{ type: 'text', text }] };
	};
}

// ---------------------------------------------------------------------------
// misc::calc —— 四则运算。显式分支求值，禁止 eval（安全）。
// ---------------------------------------------------------------------------
export const calculatorTool: ToolDefinition = {
	name: 'misc::calc',
	description: '两个数的四则运算：a op b，op 取 add/sub/mul/div',
	inputSchema: {
		type: 'object',
		properties: {
			a: { type: 'number', description: '左操作数' },
			op: { type: 'string', enum: ['add', 'sub', 'mul', 'div'], description: '运算类型' },
			b: { type: 'number', description: '右操作数' },
		},
		required: ['a', 'op', 'b'],
	},
	usage: '两个数四则运算（add/sub/mul/div）。用于精确计算，不要在正文手算。',
	source: 'builtin',
};

export function createCalculatorHandler(log?: MinimalLogger | null): ToolHandler {
	const l = loggerOf(log);
	return async (args, ctx): Promise<CallToolResult> => {
		const a = Number((args as Record<string, unknown>).a);
		const b = Number((args as Record<string, unknown>).b);
		const op = String((args as Record<string, unknown>).op);
		l.info?.(
			{ requestId: ctx.requestId, event: 'calculator.start', op, a, b },
			'misc::calc start',
		);
		let r: number;
		switch (op) {
			case 'add':
				r = a + b;
				break;
			case 'sub':
				r = a - b;
				break;
			case 'mul':
				r = a * b;
				break;
			case 'div':
				if (b === 0) {
					return { content: [{ type: 'text', text: 'division by zero' }], isError: true };
				}
				r = a / b;
				break;
			default:
				return { content: [{ type: 'text', text: `unknown op: ${op}` }], isError: true };
		}
		return { content: [{ type: 'text', text: String(r) }] };
	};
}

// ---------------------------------------------------------------------------
// misc::now —— 返回当前 UTC 时间（ISO 8601）。agent 常用工具，无外部依赖。
// ---------------------------------------------------------------------------
export const datetimeTool: ToolDefinition = {
	name: 'misc::now',
	description: '返回当前 UTC 时间，ISO 8601 格式',
	inputSchema: { type: 'object', properties: {} },
	usage: '返回当前 UTC 时间（ISO 8601）。',
	source: 'builtin',
};

export function createDatetimeHandler(log?: MinimalLogger | null): ToolHandler {
	const l = loggerOf(log);
	return async (_args, ctx): Promise<CallToolResult> => {
		l.info?.({ requestId: ctx.requestId, event: 'datetime.start' }, 'misc::now start');
		return { content: [{ type: 'text', text: new Date().toISOString() }] };
	};
}
