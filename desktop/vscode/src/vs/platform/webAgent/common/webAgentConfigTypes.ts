/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// web-agent 配置文件（`~/.webagent/config.json`）的纯数据类型（无 fs/node 依赖）。
// 三端共享同一 schema：
//   - UI 设置视图（WebAgentFileDataStore）读写它；
//   - platform node 侧（webAgentConfig.ts）把它折成 WAW_LLM_* env 交给子进程；
//   - 子进程 stdin-server 吃 WAW_LLM_* 构造真实 LLM（无 apiKey 降级 StubLlm）。
// 注意：UI shellPolicy 用 'ask'|'allow'|'deny'（WebAgentSettings），文件行用
// 'ask'|'allowCustomCwd'|'whitelist'（对齐 agent-service shell-policy），见映射说明。

/** 与子进程 llm-from-env.ts 的 WAW_LLM_ENV 键一一对应。 */
export interface WebAgentLlmEnv {
	apiKey: string;
	baseUrl: string;
	model: string;
	wireFormat: string;
	temperature: string;
}

export interface WebAgentProviderConfig {
	id: string;
	name: string;
	baseUrl: string;
	apiKey: string;
	wireFormat: 'openai_chat' | 'anthropic_messages' | 'openai_responses' | 'gemini_native';
	temperature?: number;
}

export interface WebAgentModelConfig {
	id: string;
	providerId: string;
	model: string;
	label: string;
	contextTokens?: number;
	isEnabled?: boolean;
}

/** shellPolicy 与 agent-service 的 shell-policy 对齐（ask / allowCustomCwd / whitelist）。 */
export type WebAgentShellPolicy = 'ask' | 'allowCustomCwd' | 'whitelist';

export interface WebAgentConfigFile {
	version: number;
	defaultModelId: string;
	autoApproveTools: boolean;
	settings: {
		workspaceRoot?: string;
		shellPolicy?: WebAgentShellPolicy;
	};
	providers: WebAgentProviderConfig[];
	models: WebAgentModelConfig[];
}

export const WEBAGENT_CONFIG_VERSION = 1;
export const WEBAGENT_CONFIG_FILENAME = 'config.json';

export const DEFAULT_WEBAGENT_PROVIDER: WebAgentProviderConfig = {
	id: 'p1',
	name: 'DeepSeek',
	baseUrl: 'https://api.deepseek.com',
	apiKey: '',
	wireFormat: 'openai_chat',
};

export const DEFAULT_WEBAGENT_MODEL: WebAgentModelConfig = {
	id: 'm1',
	providerId: 'p1',
	model: 'deepseek-chat',
	label: 'DeepSeek Chat',
	contextTokens: 65_536,
	isEnabled: true,
};

/** 首启模板：写一次后不再覆盖用户数据（读失败/缺失才重建）。 */
export function defaultWebAgentConfig(): WebAgentConfigFile {
	return {
		version: WEBAGENT_CONFIG_VERSION,
		defaultModelId: DEFAULT_WEBAGENT_MODEL.id,
		autoApproveTools: false,
		settings: {
			workspaceRoot: '',
			shellPolicy: 'ask',
		},
		providers: [{ ...DEFAULT_WEBAGENT_PROVIDER }],
		models: [{ ...DEFAULT_WEBAGENT_MODEL }],
	};
}

/**
 * UI shellPolicy（'ask'|'allow'|'deny'）⇄ 文件/agent-service 三元组双向映射。
 * - allow → allowCustomCwd（允许自定义 cwd 的 shell 命令）
 * - deny → whitelist（拒绝 shell，白名单即空）
 */
export function uiShellPolicyToConfig(value: 'ask' | 'allow' | 'deny'): WebAgentShellPolicy {
	if (value === 'allow') { return 'allowCustomCwd'; }
	if (value === 'deny') { return 'whitelist'; }
	return 'ask';
}

export function configShellPolicyToUi(value: WebAgentShellPolicy | undefined): 'ask' | 'allow' | 'deny' {
	if (value === 'allowCustomCwd') { return 'allow'; }
	if (value === 'whitelist') { return 'deny'; }
	return 'ask';
}
