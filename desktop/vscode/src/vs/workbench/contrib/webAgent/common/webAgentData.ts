/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { type Event } from '../../../../base/common/event.js';
import {
	type WebAgentModelConfig,
	type WebAgentProviderConfig,
} from '../../../../platform/webAgent/common/webAgentConfigTypes.js';

/**
 * Shared constants and types for the web-agent Settings and Models views.
 *
 * This module is deliberately free of any backend wiring. It models the data
 * shapes web-agent exposes (workdir, shell policy, provider/model catalogs) and
 * provides an {@link IWebAgentDataStore} contract implemented by
 * {@link WebAgentFileDataStore} (reads/writes `{userDataPath}/webagent/config.json`).
 */

/** Generic hook interface injected into views so data can be swapped later. */
export interface IWebAgentDataStore {
	readonly onDidChange: Event<void>;
	readonly settings: WebAgentSettings;
	getSetting<T>(key: string): T | undefined;
	setSetting(key: string, value: unknown): Promise<void>;
	readonly models: readonly WebAgentModelProvider[];
	/** The active model id (config `defaultModelId`); undefined when unset/empty. */
	readonly defaultModelId: string | undefined;
	setModelEnabled(id: string, enabled: boolean): Promise<void>;
	addProvider(config: WebAgentProviderConfig): Promise<void>;
	updateProvider(id: string, patch: Partial<WebAgentProviderConfig>): Promise<void>;
	removeProvider(id: string): Promise<void>;
	addModel(config: WebAgentModelConfig): Promise<void>;
	updateModel(id: string, patch: Partial<WebAgentModelConfig>): Promise<void>;
	removeModel(id: string): Promise<void>;
	setDefaultModel(id: string): Promise<void>;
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
	readonly autoApproveTools: boolean;
}

export interface WebAgentModel {
	/** Stable internal model id (config `models[].id`; the active-model/default id). */
	readonly id: string;
	/** Endpoint model string (config `models[].model`) sent to the provider. */
	readonly modelId: string;
	/** Display name (config `models[].label`). */
	readonly name: string;
	readonly description?: string;
	readonly contextWindow?: number;
	readonly enabled: boolean;
	readonly isDefault: boolean;
}

export interface WebAgentModelProvider {
	readonly id: string;
	readonly name: string;
	readonly description?: string;
	readonly enabled: boolean;
	readonly baseUrl: string;
	readonly wireFormat: string;
	readonly hasApiKey: boolean;
	readonly temperature?: number;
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
		key: 'autoApproveTools',
		title: 'Auto-approve read-only tools',
		description: 'Automatically approve trusted, non-destructive tool calls without prompting.',
		type: 'boolean',
	},
];
