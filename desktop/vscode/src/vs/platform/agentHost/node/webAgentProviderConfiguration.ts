/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// webAgent 提供者的设置页桥：仿 codexProviderConfiguration 声明设置项，并指向
// 配置文件（config.json）。当前只有一个占位描述性设置；真实 web-agent 后端接入后
// 在这里补充 endpoint / token / 模型等项。
import { join } from '../../../base/common/path.js';
import { URI } from '../../../base/common/uri.js';
import { localize } from '../../../nls.js';
import type { IAgentCustomizationSettingsRegistration } from '../common/agentCustomizationSettings.js';
import { WEBAGENT_PROVIDER_ID } from './webAgent.js';

/**
 * 构建设置注册。userHome 用于定位默认配置文件（`~/.webagent/config.json`，
 * 与 web-agent 后端的配置根对齐）。
 */
export function createWebAgentProviderConfiguration(userHome: URI): IAgentCustomizationSettingsRegistration {
	return {
		provider: WEBAGENT_PROVIDER_ID,
		title: localize('webagent.configuration.title', "Web Agent"),
		description: localize('webagent.configuration.description', "Configure Web Agent onboarding options. Backend connection is not yet wired: this settings page is a scaffold."),
		properties: {
			'webagent.onboarding': {
				type: 'string',
				title: localize('webagent.configuration.onboarding', "Onboarding"),
				description: localize('webagent.configuration.onboarding.description', "Scaffold setting; real backend options arrive with the service adapter."),
				default: '',
			},
		},
		settings: [
			{ key: 'webagent.onboarding', group: localize('webagent.configuration.onboarding', "Onboarding") },
		],
		configurationFile: {
			resource: URI.file(join(userHome.fsPath, '.webagent', 'config.json')).toString(),
			title: localize('webagent.configuration.file.title', "Advanced configuration"),
			description: localize('webagent.configuration.file.description', "Open the Web Agent configuration file."),
			openLabel: localize('webagent.configuration.file.open', "Open config.json"),
		},
	};
}
