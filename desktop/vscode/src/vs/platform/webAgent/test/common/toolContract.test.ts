/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { CallToolResult, OpenAiTool, RegisteredTool, ToolDefinition, ToolHandler } from '../../common/toolContract.js';
import { IToolRegistry } from '../../common/toolContract.js';

suite('webAgent.toolContract', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('ToolDefinition / ToolContext / CallToolResult are structurally well-formed types', () => {
		// 骨架阶段最小契约断言：类型按 web-agent 迁移，字段名与语义一致。
		const definition: ToolDefinition = {
			name: 'shell_exec',
			description: 'run a shell command',
			inputSchema: {
				type: 'object',
				properties: { command: { type: 'string' } },
				required: ['command']
			},
			source: 'builtin',
			category: 'shell'
		};
		const handler: ToolHandler = async (args, ctx) => {
			assert.ok(ctx.requestId.length > 0);
			assert.deepStrictEqual(args, { command: 'echo hi' });
			return { content: [{ type: 'text', text: 'hi' }] };
		};
		const registered: RegisteredTool = { definition, handler };
		assert.strictEqual(registered.definition.name, 'shell_exec');
		assert.strictEqual(registered.definition.inputSchema.required?.[0], 'command');
		const result: CallToolResult = { content: [{ type: 'json', json: { ok: true } }], isError: false };
		assert.strictEqual(result.isError, false);
		const toOpenAi: OpenAiTool = {
			type: 'function',
			function: { name: 'shell_exec', parameters: definition.inputSchema }
		};
		assert.strictEqual(toOpenAi.function.parameters.type, 'object');
	});

	test('IToolRegistry token is exported as a vscode service decorator', () => {
		// 骨架阶段只验证 token 存在可用；具体实现由后续阶段提供。
		assert.ok(IToolRegistry);
	});
});
