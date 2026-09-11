/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// webAgent 工具注册中心（IToolRegistry 的实现类）。
// 收敛自 S1 `./toolContract.ts` 只声明的接口 + web-agent tool-registry.ts 的语义：
//   - register / registerBuiltin：同名重复注册抛错（source 语义一致）
//   - unregister / unregisterByPluginId / listByPluginId / list / get / toOpenAiTools
// 单一职责：注册与查找工具，不含执行逻辑（执行由 IServerToolGroup 桥接 / bridge 层完成）。
import type {
	IToolRegistry,
	OpenAiTool,
	RegisteredTool,
	ToolDefinition,
	ToolHandler,
} from './toolContract.js';

export class WebAgentToolRegistry implements IToolRegistry {
	declare readonly _serviceBrand: undefined;

	private readonly _tools = new Map<string, RegisteredTool>();

	register(definition: ToolDefinition, handler: ToolHandler): void {
		if (!definition?.name) {
			throw new Error('tool definition requires a name');
		}
		if (this._tools.has(definition.name)) {
			throw new Error(`tool already registered: ${definition.name}`);
		}
		this._tools.set(definition.name, { definition, handler });
	}

	registerBuiltin(definition: ToolDefinition, handler: ToolHandler): void {
		this.register({ ...definition, source: 'builtin' }, handler);
	}

	unregister(name: string): boolean {
		return this._tools.delete(name);
	}

	unregisterByPluginId(pluginId: string): string[] {
		const removed: string[] = [];
		for (const [name, { definition }] of this._tools) {
			if (definition.pluginId === pluginId) {
				this._tools.delete(name);
				removed.push(name);
			}
		}
		return removed;
	}

	listByPluginId(pluginId: string): ToolDefinition[] {
		const out: ToolDefinition[] = [];
		for (const { definition } of this._tools.values()) {
			if (definition.pluginId === pluginId) {
				out.push(definition);
			}
		}
		return out;
	}

	get(name: string): RegisteredTool | undefined {
		return this._tools.get(name);
	}

	list(): ToolDefinition[] {
		return [...this._tools.values()].map(({ definition }) => definition);
	}

	toOpenAiTools(opts?: { onlyBuiltin?: boolean }): OpenAiTool[] {
		const out: OpenAiTool[] = [];
		for (const { definition } of this._tools.values()) {
			if (opts?.onlyBuiltin && definition.source !== 'builtin') {
				continue;
			}
			out.push({
				type: 'function',
				function: {
					name: definition.name,
					...(definition.description !== undefined ? { description: definition.description } : {}),
					parameters: definition.inputSchema,
				},
			});
		}
		return out;
	}
}
