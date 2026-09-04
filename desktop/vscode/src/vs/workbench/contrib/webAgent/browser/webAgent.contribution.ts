/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { aiCustomizationManagementSectionRegistry } from '../../chat/browser/aiCustomization/aiCustomizationManagementSectionRegistry.js';
import { AICustomizationManagementSection, AICustomizationSources } from '../../chat/common/aiCustomizationWorkspaceService.js';
import { ICustomizationHarnessService, ICustomizationItem, ICustomizationItemProvider } from '../../chat/common/customizationHarnessService.js';
import { SessionType } from '../../chat/common/chatSessionsService.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IUserDataProfilesService } from '../../../../platform/userDataProfile/common/userDataProfile.js';
import { IAgentHostService } from '../../../../platform/agentHost/common/agentService.js';
import { WebAgentFileDataStore } from '../common/webAgentFileDataStore.js';
import { WebAgentManagementWidget } from './webAgentManagementWidget.js';

/** web-agent 内置工具集在 Plugins 面板合成项的 provider 标识。 */
const WEBAGENT_PROVIDER_ID = 'webagent';
/** 合成「内置工具」插件项的稳定 URI 标识。 */
const WEBAGENT_BUILTIN_URI = URI.from({ scheme: 'webagent', path: '/builtin-tools' });

/**
 * 把子进程上报的内置工具目录（经 rootState `AgentInfo.tools` 传输）在 Plugins
 * 面板呈现为单个「内置工具」插件项。工具目录变化（根状态更新）时经 onDidChange
 * 通知列表刷新。工具集为空/未就绪时返回 undefined，面板自然隐藏该项。
 */
class WebAgentBuiltinToolItemProvider extends Disposable implements ICustomizationItemProvider {
	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	constructor(private readonly _agentHostService: IAgentHostService) {
		super();
		this._register(this._agentHostService.rootState.onDidChange(() => {
			this._onDidChange.fire();
		}));
	}

	async provideChatSessionCustomizations(_sessionResource: URI, _token: CancellationToken): Promise<ICustomizationItem[] | undefined> {
		const rootState = this._agentHostService.rootState.value;
		if (rootState instanceof Error || !rootState) {
			return undefined;
		}
		const agent = rootState.agents.find(a => a.provider === WEBAGENT_PROVIDER_ID);
		const tools = agent?.tools;
		if (!tools || tools.length === 0) {
			return undefined;
		}
		const item: ICustomizationItem = {
			itemKey: WEBAGENT_BUILTIN_URI.toString(),
			uri: WEBAGENT_BUILTIN_URI,
			type: 'plugin',
			name: localize('webAgent.builtinTools.name', '内置工具'),
			description: localize('webAgent.builtinTools.description', '{0} 个 web-agent 内置工具。', tools.length),
			source: AICustomizationSources.builtin,
			extensionId: undefined,
			pluginUri: WEBAGENT_BUILTIN_URI,
			enabled: true,
			badge: String(tools.length),
			badgeTooltip: localize('webAgent.builtinTools.badge', '{0} 个内置工具', tools.length),
		};
		return [item];
	}
}

/**
 * Registers the web-agent Settings + Models views into the workbench as a
 * contribution to the AI Customizations "Agent Settings" (HarnessSettings)
 * section, alongside the built-in prompts/plugins/mcp sections.
 *
 * The section is opened via the standard `workbench.action.openCustomizationList`
 * / "Open Customizations" flow. A single shared mock {@link WebAgentMockDataStore}
 * backs both views until the integration line wires the real web-agent backend;
 * swap `dataStore` below with the live service.
 */
export class WebAgentContribution extends Disposable implements IWorkbenchContribution {
	readonly dataStore: WebAgentFileDataStore;

	constructor(
		@IUserDataProfilesService userDataProfilesService: IUserDataProfilesService,
		@IFileService fileService: IFileService,
		@ICustomizationHarnessService harnessService: ICustomizationHarnessService,
		@IAgentHostService agentHostService: IAgentHostService,
	) {
		super();
		this.dataStore = new WebAgentFileDataStore(userDataProfilesService, fileService);
		// web-agent 内嵌版取代内置 agent：注册一个同 id(Local) 的 shadow harness 覆盖
		// core 默认(见 CustomizationHarnessServiceBase._getAllHarnesses 的同 id 覆盖逻辑)，
		// 仅在本 web-agent 实例生效，不影响其它 Copilot 面板与测试 fixture。
		// 侧栏只保留 web-agent 对应的功能面：统一 plugins 侧栏(skill+mcp+plugin 并入 Plugin
		// 概念)、Settings(含 models)，隐藏 vscode Copilot customization 体系里 web-agent
		// 后端无对应实现的项(instructions/agents/hooks/prompts/mcp/skills/tools)。
		this._register(harnessService.registerExternalHarness({
			id: SessionType.Local,
			label: localize('harness.local', 'Local'),
			icon: ThemeIcon.fromId(Codicon.vm.id),
			itemProvider: new WebAgentBuiltinToolItemProvider(agentHostService),
			hiddenSections: [
				AICustomizationManagementSection.Tools,
				AICustomizationManagementSection.McpServers,
				AICustomizationManagementSection.Skills,
				AICustomizationManagementSection.Instructions,
				AICustomizationManagementSection.Agents,
				AICustomizationManagementSection.Hooks,
				AICustomizationManagementSection.Prompts,
			],
		}));
		this._register(aiCustomizationManagementSectionRegistry.register({
			id: AICustomizationManagementSection.HarnessSettings,
			label: localize('webAgent.settings.label', 'Settings'),
			icon: Codicon.wand,
			description: localize('webAgent.settings.description', 'Settings and models for the web-agent.'),
			supportsHarness: harnessId => harnessId === 'local',
			create: (instantiationService, container) => {
				return instantiationService.createInstance(WebAgentManagementWidget, container, this.dataStore);
			},
		}));
	}
}

registerWorkbenchContribution2(
	'workbench.contrib.webAgent',
	WebAgentContribution,
	WorkbenchPhase.AfterRestored,
);
