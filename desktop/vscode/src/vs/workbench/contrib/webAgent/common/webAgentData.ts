/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';

/**
 * Shared constants and types for the web-agent Settings and Models views.
 *
 * This module is deliberately free of any backend wiring. It models the data
 * shapes web-agent exposes (workdir, shell policy, provider/model catalogs) and
 * provides an {@link IWebAgentDataStore} contract plus a default offline
 * implementation backed by in-memory mock data. The integration line replaces
 * `localStorage`/mock reads and `setValue` with real `@waw/*` HTTP/WebSocket
 * calls without touching these view components.
 */

/** Generic hook interface injected into views so data can be swapped later. */
export interface IWebAgentDataStore {
	readonly onDidChange: Event<void>;
	readonly settings: WebAgentSettings;
	getSetting<T>(key: string): T | undefined;
	setSetting(key: string, value: unknown): Promise<void>;
	readonly models: readonly WebAgentModelProvider[];
	setModelEnabled(id: string, enabled: boolean): Promise<void>;
}

/** One row in the Settings form (AI Customizations card/row layout). */
export interface IWebAgentSettingDescriptor {
	readonly key: string;
	readonly title: string;
	readonly description?: string;
	readonly type: 'select' | 'boolean' | 'text';
	readonly options?: { readonly label: string; readonly value: string }[];
	readonly placeholder?: string;
}

export interface WebAgentSettings {
	readonly workdir: string;
	readonly shellPolicy: 'ask' | 'allow' | 'deny';
	readonly defaultModel: string;
	readonly autoApproveTools: boolean;
}

export interface WebAgentModel {
	readonly id: string;
	readonly name: string;
	readonly description?: string;
	readonly contextWindow?: number;
	readonly enabled: boolean;
}

export interface WebAgentModelProvider {
	readonly id: string;
	readonly name: string;
	readonly description?: string;
	readonly enabled: boolean;
	readonly models: readonly WebAgentModel[];
}

export const WEB_AGENT_SETTING_DESCRIPTORS: readonly IWebAgentSettingDescriptor[] = [
	{
		key: 'workdir',
		title: 'Working Directory',
		description: 'Root folder the web-agent operates in when it runs tools and reads files.',
		type: 'text',
		placeholder: '/path/to/workspace',
	},
	{
		key: 'shellPolicy',
		title: 'Shell Command Policy',
		description: 'Controls whether the agent may run shell commands and whether it needs approval.',
		type: 'select',
		options: [
			{ label: 'Always ask', value: 'ask' },
			{ label: 'Allow automatically', value: 'allow' },
			{ label: 'Deny', value: 'deny' },
		],
	},
	{
		key: 'defaultModel',
		title: 'Default Model',
		description: 'Model used for new conversations when none is selected explicitly.',
		type: 'select',
	},
	{
		key: 'autoApproveTools',
		title: 'Auto-approve read-only tools',
		description: 'Automatically approve trusted, non-destructive tool calls without prompting.',
		type: 'boolean',
	},
];

const DEFAULT_MOCK_SETTINGS: WebAgentSettings = {
	workdir: '/workspace/web-agent',
	shellPolicy: 'ask',
	defaultModel: 'deepseek-chat',
	autoApproveTools: true,
};

/** Static offline data store used until the integration line wires a real backend. */
export class WebAgentMockDataStore extends Disposable implements IWebAgentDataStore {
	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	private readonly _settings: WebAgentSettings = { ...DEFAULT_MOCK_SETTINGS };
	private readonly _enabledModelIds: Set<string> = new Set(['deepseek-chat', 'deepseek-reasoner']);
	private readonly _models: WebAgentModelProvider[] = [
		{
			id: 'deepseek',
			name: 'DeepSeek',
			description: 'DeepSeek hosted models.',
			enabled: true,
			models: [
				{ id: 'deepseek-chat', name: 'DeepSeek Chat', description: 'General conversation.', contextWindow: 64000, enabled: true },
				{ id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', description: 'Reasoning focused.', contextWindow: 64000, enabled: true },
			],
		},
		{
			id: 'openai-compatible',
			name: 'OpenAI Compatible',
			description: 'Self-hosted or BYO OpenAI-compatible endpoint.',
			enabled: false,
			models: [
				{ id: 'gpt-4o', name: 'GPT-4o', contextWindow: 128000, enabled: false },
			],
		},
		{
			id: 'local',
			name: 'Local (Ollama)',
			description: 'Local models served over Ollama.',
			enabled: false,
			models: [
				{ id: 'llama3', name: 'Llama 3', contextWindow: 8192, enabled: false },
			],
		},
	];

	get settings(): WebAgentSettings {
		return this._settings;
	}

	getSetting<T>(key: string): T | undefined {
		return (this._settings as unknown as Record<string, unknown>)[key] as T | undefined;
	}

	async setSetting(key: string, value: unknown): Promise<void> {
		(this._settings as unknown as Record<string, unknown>)[key] = value;
		this._onDidChange.fire();
	}

	get models(): readonly WebAgentModelProvider[] {
		return this._models.map(provider => ({
			...provider,
			enabled: provider.models.some(m => this._enabledModelIds.has(m.id)),
			models: provider.models.map(m => ({ ...m, enabled: this._enabledModelIds.has(m.id) })),
		}));
	}

	async setModelEnabled(id: string, enabled: boolean): Promise<void> {
		if (enabled) {
			this._enabledModelIds.add(id);
		} else {
			this._enabledModelIds.delete(id);
		}
		this._onDidChange.fire();
	}
}
