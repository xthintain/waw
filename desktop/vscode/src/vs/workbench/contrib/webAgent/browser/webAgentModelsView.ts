/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/webAgent.css';
import * as DOM from '../../../../base/browser/dom.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { SelectBox } from '../../../../base/browser/ui/selectBox/selectBox.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import {
	defaultButtonStyles,
	defaultCheckboxStyles,
	defaultInputBoxStyles,
	defaultSelectBoxStyles,
} from '../../../../platform/theme/browser/defaultStyles.js';
import type { WebAgentModelConfig, WebAgentProviderConfig } from '../../../../platform/webAgent/common/webAgentConfigTypes.js';
import type { IWebAgentDataStore, WebAgentModel, WebAgentModelProvider } from '../common/webAgentData.js';

/** wireFormat 下拉选项（与 config schema 的取值一致）。 */
const WIRE_FORMAT_OPTIONS: ReadonlyArray<{ label: string; value: string }> = [
	{ label: 'OpenAI Chat', value: 'openai_chat' },
	{ label: 'OpenAI Responses', value: 'openai_responses' },
	{ label: 'Anthropic Messages', value: 'anthropic_messages' },
	{ label: 'Gemini Native', value: 'gemini_native' },
];

/** wireFormat 徽标文案（缺省回退原值）。 */
const WIRE_BADGE: Record<string, string> = {
	openai_chat: 'OpenAI Chat',
	openai_responses: 'OpenAI Responses',
	anthropic_messages: 'Anthropic Messages',
	gemini_native: 'Gemini Native',
};

/** 表单字段描述（渲染进 Models 页内嵌面板）。 */
interface IFormField {
	readonly key: string;
	readonly label: string;
	readonly type: 'text' | 'select' | 'boolean';
	readonly options?: ReadonlyArray<{ label: string; value: string }>;
	readonly placeholder?: string;
	readonly value?: string;
	/** 字段下方的灰字说明（对齐 vscode 设置页风格）。 */
	readonly description?: string;
}

/** 表单对话框返回值。 */
interface IFormResult {
	readonly confirmed: boolean;
	readonly values: Record<string, string>;
}

/**
 * 解析可选数字字段：空串 / 非数字回退 undefined。
 */
function asOptionalNumber(value: string): number | undefined {
	const trimmed = value.trim();
	if (!trimmed) {
		return undefined;
	}
	const parsed = Number(trimmed);
	return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Web-agent Models view.
 *
 * A vscode-native, multi-provider model manager. Providers are grouped as cards
 * (each with its own baseUrl / wireFormat / apiKey / temperature); within each
 * card the models are listed with a radio to activate the default model. Reads
 * are done through {@link IWebAgentDataStore} and writes go back through its
 * CRUD methods, so everything lands in `config.json`.
 */
export class WebAgentModelsView extends Disposable {
	private readonly container: HTMLElement;
	private readonly renderDisposables = this._register(new DisposableStore());
	/** 静态壳（标题/工具栏/搜索）的持久释放位：不随 updateList() 的 clear() 一起被销毁。 */
	private readonly shellDisposables = this._register(new DisposableStore());
	/** 内嵌表单面板的释放位：打开/关闭时清空，随视图销毁时兜底释放。 */
	private readonly formDisposables = this._register(new DisposableStore());
	private listContainer!: HTMLElement;
	private formHost!: HTMLElement;

	private query = '';
	private readonly collapsed = new Set<string>();

	constructor(
		parent: HTMLElement,
		private readonly dataStore: IWebAgentDataStore,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@INotificationService private readonly notificationService: INotificationService,
		@IDialogService private readonly dialogService: IDialogService,
	) {
		super();
		this.container = DOM.append(parent, DOM.$('.web-agent-models'));
		this.renderShell();
		this._register(this.dataStore.onDidChange(() => this.updateList()));
		this.updateList();
	}

	layout(): void {
		this.container.classList.toggle('narrow', this.container.clientWidth < 560);
	}

	/** 静态壳：标题 + 顶部工具栏（添加供应商 + 搜索），只建一次避免输入框焦点丢失。 */
	private renderShell(): void {
		const content = DOM.append(this.container, DOM.$('.web-agent-models-content'));
		DOM.append(content, DOM.$('h1')).textContent = localize('webAgent.models.title', 'Models');
		DOM.append(content, DOM.$('p.web-agent-models-intro')).textContent = localize(
			'webAgent.models.intro',
			'Manage the LLM providers and models the web-agent uses in this workspace.',
		);

		const toolbar = DOM.append(content, DOM.$('.web-agent-models-toolbar'));

		const addButton = this.shellDisposables.add(new Button(toolbar, { ...defaultButtonStyles }));
		addButton.label = localize('webAgent.models.addProvider', 'Add Provider');
		this.shellDisposables.add(addButton.onDidClick(() => void this.addProvider()));

		const searchWrap = DOM.append(toolbar, DOM.$('.web-agent-models-search'));
		const search = this.shellDisposables.add(new InputBox(
			searchWrap,
			this.contextViewService,
			{
				ariaLabel: localize('webAgent.models.search', 'Search providers or models'),
				placeholder: localize('webAgent.models.searchPlaceholder', 'Search providers or models'),
				inputBoxStyles: { ...defaultInputBoxStyles },
			},
		));
		search.value = this.query;
		this.shellDisposables.add(search.onDidChange(text => {
			this.query = text;
			this.updateList();
		}));

		// 内嵌表单面板宿主：位于工具栏下方、列表上方；打开时渲染卡片，其余时间为空。
		this.formHost = DOM.append(content, DOM.$('.web-agent-form-host'));
		this.listContainer = DOM.append(content, DOM.$('.web-agent-models-list'));
	}

	/** 仅刷新供应商/模型列表（保留查询串与折叠状态）。 */
	private updateList(): void {
		this.renderDisposables.clear();
		DOM.clearNode(this.listContainer);

		const providers = this.filterProviders(this.dataStore.models);
		if (providers.length === 0) {
			DOM.append(this.listContainer, DOM.$('p.web-agent-models-empty')).textContent = localize(
				'webAgent.models.empty',
				'No providers yet.',
			);
			return;
		}
		for (const provider of providers) {
			this.renderProvider(this.listContainer, provider);
		}
	}

	private filterProviders(providers: readonly WebAgentModelProvider[]): WebAgentModelProvider[] {
		const q = this.query.trim().toLowerCase();
		if (!q) {
			return [...providers];
		}
		return providers.filter(p => {
			if (p.name.toLowerCase().includes(q) || p.baseUrl.toLowerCase().includes(q)) {
				return true;
			}
			return p.models.some(m => m.name.toLowerCase().includes(q) || m.modelId.toLowerCase().includes(q));
		});
	}

	private renderProvider(parent: HTMLElement, provider: WebAgentModelProvider): void {
		const section = DOM.append(parent, DOM.$('.web-agent-models-provider'));
		const header = DOM.append(section, DOM.$('.web-agent-models-provider-header'));

		const info = DOM.append(header, DOM.$('.web-agent-models-provider-info'));
		info.classList.add('clickable');
		const heading = DOM.append(info, DOM.$('.web-agent-models-provider-heading'));
		DOM.append(heading, DOM.$('.web-agent-models-provider-name')).textContent = provider.name;
		DOM.append(heading, DOM.$('.web-agent-models-wire-badge')).textContent = WIRE_BADGE[provider.wireFormat] ?? provider.wireFormat;
		if (!provider.hasApiKey) {
			DOM.append(heading, DOM.$('.web-agent-models-warn')).textContent = localize(
				'webAgent.models.missingKey',
				'Missing API Key',
			);
		}
		DOM.append(info, DOM.$('.web-agent-models-provider-base')).textContent = provider.baseUrl;
		this.renderDisposables.add(DOM.addDisposableListener(info, DOM.EventType.CLICK, () => {
			this.toggleCollapsed(provider.id);
		}));

		const actions = DOM.append(header, DOM.$('.web-agent-models-provider-actions'));
		const editButton = this.renderDisposables.add(new Button(actions, { ...defaultButtonStyles, secondary: true }));
		editButton.label = localize('webAgent.models.edit', 'Edit');
		this.renderDisposables.add(editButton.onDidClick(() => void this.editProvider(provider)));
		const deleteButton = this.renderDisposables.add(new Button(actions, { ...defaultButtonStyles, secondary: true }));
		deleteButton.label = localize('webAgent.models.delete', 'Delete');
		this.renderDisposables.add(deleteButton.onDidClick(() => void this.deleteProvider(provider)));

		if (this.collapsed.has(provider.id)) {
			return;
		}

		const card = DOM.append(section, DOM.$('.web-agent-models-card'));
		if (provider.models.length === 0) {
			DOM.append(card, DOM.$('p.web-agent-models-empty')).textContent = localize(
				'webAgent.models.noModels',
				'No models yet.',
			);
		} else {
			for (const model of provider.models) {
				this.renderModel(card, model);
			}
		}

		const addModelRow = DOM.append(card, DOM.$('.web-agent-models-row.web-agent-models-add-model'));
		const addModelButton = this.renderDisposables.add(new Button(addModelRow, { ...defaultButtonStyles, secondary: true }));
		addModelButton.label = localize('webAgent.models.addModel', 'Add Model');
		this.renderDisposables.add(addModelButton.onDidClick(() => void this.addModel(provider)));
	}

	private toggleCollapsed(id: string): void {
		if (this.collapsed.has(id)) {
			this.collapsed.delete(id);
		} else {
			this.collapsed.add(id);
		}
		this.updateList();
	}

	private renderModel(parent: HTMLElement, model: WebAgentModel): void {
		const row = DOM.append(parent, DOM.$('.web-agent-models-row'));

		const radio = DOM.append(row, DOM.$('input.web-agent-models-radio')) as HTMLInputElement;
		radio.type = 'radio';
		radio.name = 'webagent-active-model';
		radio.checked = model.isDefault;
		radio.setAttribute('aria-label', localize('webAgent.models.activate', 'Activate {0}', model.name));
		this.renderDisposables.add(DOM.addDisposableListener(radio, DOM.EventType.CHANGE, () => {
			if (radio.checked) {
				void this.dataStore.setDefaultModel(model.id);
			}
		}));

		const labels = DOM.append(row, DOM.$('.web-agent-models-labels'));
		const nameRow = DOM.append(labels, DOM.$('.web-agent-models-name-row'));
		DOM.append(nameRow, DOM.$('.web-agent-models-name')).textContent = model.name;
		if (model.modelId) {
			DOM.append(nameRow, DOM.$('.web-agent-models-context')).textContent = model.modelId;
		}
		if (typeof model.contextWindow === 'number') {
			DOM.append(labels, DOM.$('.web-agent-models-description')).textContent = localize(
				'webAgent.models.contextTokens',
				'{0} tokens',
				String(model.contextWindow),
			);
		}

		if (model.isDefault) {
			DOM.append(row, DOM.$('.web-agent-models-current')).textContent = localize('webAgent.models.current', 'Current');
		}

		const actions = DOM.append(row, DOM.$('.web-agent-models-row-actions'));
		const configButton = this.renderDisposables.add(new Button(actions, { ...defaultButtonStyles, secondary: true }));
		configButton.label = localize('webAgent.models.configure', 'Configure');
		this.renderDisposables.add(configButton.onDidClick(() => void this.editModel(model)));
		const deleteButton = this.renderDisposables.add(new Button(actions, { ...defaultButtonStyles, secondary: true }));
		deleteButton.label = localize('webAgent.models.delete', 'Delete');
		this.renderDisposables.add(deleteButton.onDidClick(() => void this.deleteModel(model)));
	}

	// -------------------------------------------------------------------------
	// Provider CRUD
	// -------------------------------------------------------------------------

	private async addProvider(): Promise<void> {
		const result = await this.openFormPanel(
			localize('webAgent.models.addProviderTitle', 'Add Provider'),
			[
				{ key: 'name', label: localize('webAgent.models.name', 'Name'), type: 'text', placeholder: localize('webAgent.models.nameHint', 'e.g. DeepSeek') },
				{ key: 'baseUrl', label: localize('webAgent.models.baseUrl', 'Base URL'), type: 'text', placeholder: 'https://api.example.com', description: localize('webAgent.models.baseUrlHint', 'The API endpoint to send requests to.') },
				{ key: 'apiKey', label: localize('webAgent.models.apiKey', 'API Key'), type: 'text', placeholder: localize('webAgent.models.apiKeyHint', 'Optional'), description: localize('webAgent.models.apiKeyDesc', 'Stored in this workspace’s config file.') },
				{ key: 'wireFormat', label: localize('webAgent.models.wireFormat', 'Wire Format'), type: 'select', options: WIRE_FORMAT_OPTIONS, description: localize('webAgent.models.wireFormatDesc', 'How the provider is called on the wire.') },
				{ key: 'temperature', label: localize('webAgent.models.temperature', 'Temperature'), type: 'text', placeholder: localize('webAgent.models.optionalNumber', 'Optional'), description: localize('webAgent.models.temperatureDesc', 'Sampling temperature. Leave empty for the default.') },
			],
		);
		if (!result.confirmed) {
			return;
		}
		const config: WebAgentProviderConfig = {
			id: '',
			name: result.values.name.trim() || 'Provider',
			baseUrl: result.values.baseUrl.trim(),
			apiKey: result.values.apiKey.trim(),
			wireFormat: result.values.wireFormat as WebAgentProviderConfig['wireFormat'],
			...(typeof asOptionalNumber(result.values.temperature) === 'number' ? { temperature: asOptionalNumber(result.values.temperature) as number } : {}),
		};
		await this.safe(() => this.dataStore.addProvider(config));
	}

	private async editProvider(provider: WebAgentModelProvider): Promise<void> {
		const result = await this.openFormPanel(
			localize('webAgent.models.editProviderTitle', 'Edit Provider'),
			[
				{ key: 'name', label: localize('webAgent.models.name', 'Name'), type: 'text', value: provider.name },
				{ key: 'baseUrl', label: localize('webAgent.models.baseUrl', 'Base URL'), type: 'text', value: provider.baseUrl, description: localize('webAgent.models.baseUrlHint', 'The API endpoint to send requests to.') },
				{ key: 'apiKey', label: localize('webAgent.models.apiKey', 'API Key'), type: 'text', value: '', description: localize('webAgent.models.apiKeyEdgeHint', 'Leave empty to keep the current key.') },
				{ key: 'wireFormat', label: localize('webAgent.models.wireFormat', 'Wire Format'), type: 'select', options: WIRE_FORMAT_OPTIONS, value: provider.wireFormat },
				{ key: 'temperature', label: localize('webAgent.models.temperature', 'Temperature'), type: 'text', value: provider.temperature !== undefined ? String(provider.temperature) : '', description: localize('webAgent.models.temperatureDesc', 'Sampling temperature. Leave empty for the default.') },
			],
		);
		if (!result.confirmed) {
			return;
		}
		const patch: Partial<WebAgentProviderConfig> = {
			name: result.values.name.trim() || provider.name,
			baseUrl: result.values.baseUrl.trim(),
			wireFormat: result.values.wireFormat as WebAgentProviderConfig['wireFormat'],
		};
		if (result.values.apiKey.trim()) {
			patch.apiKey = result.values.apiKey.trim();
		}
		const temperature = asOptionalNumber(result.values.temperature);
		if (temperature !== undefined) {
			patch.temperature = temperature;
		}
		await this.safe(() => this.dataStore.updateProvider(provider.id, patch));
	}

	private async deleteProvider(provider: WebAgentModelProvider): Promise<void> {
		const confirmed = await this.confirm(
			localize('webAgent.models.deleteProviderTitle', 'Delete Provider'),
			localize('webAgent.models.deleteProviderMessage', 'Delete "{0}" and all of its models?', provider.name),
		);
		if (!confirmed) {
			return;
		}
		await this.safe(() => this.dataStore.removeProvider(provider.id));
	}

	// -------------------------------------------------------------------------
	// Model CRUD
	// -------------------------------------------------------------------------

	private async addModel(provider: WebAgentModelProvider): Promise<void> {
		const result = await this.openFormPanel(
			localize('webAgent.models.addModelTitle', 'Add Model'),
			[
				{ key: 'label', label: localize('webAgent.models.label', 'Label'), type: 'text', placeholder: localize('webAgent.models.labelHint', 'Display name'), description: localize('webAgent.models.labelDesc', 'How this model appears in the picker.') },
				{ key: 'model', label: localize('webAgent.models.model', 'Model'), type: 'text', placeholder: localize('webAgent.models.modelHint', 'e.g. deepseek-chat'), description: localize('webAgent.models.modelDesc', 'The model identifier sent to the provider.') },
				{ key: 'contextTokens', label: localize('webAgent.models.contextTokens', 'Context Tokens'), type: 'text', placeholder: localize('webAgent.models.optionalNumber', 'Optional'), description: localize('webAgent.models.contextTokensDesc', 'Maximum context window in tokens.') },
			],
		);
		if (!result.confirmed) {
			return;
		}
		const config: WebAgentModelConfig = {
			id: '',
			providerId: provider.id,
			model: result.values.model.trim(),
			label: result.values.label.trim() || result.values.model.trim(),
			...(typeof asOptionalNumber(result.values.contextTokens) === 'number' ? { contextTokens: asOptionalNumber(result.values.contextTokens) as number } : {}),
		};
		await this.safe(() => this.dataStore.addModel(config));
	}

	private async editModel(model: WebAgentModel): Promise<void> {
		const result = await this.openFormPanel(
			localize('webAgent.models.editModelTitle', 'Configure Model'),
			[
				{ key: 'label', label: localize('webAgent.models.label', 'Label'), type: 'text', value: model.name },
				{ key: 'model', label: localize('webAgent.models.model', 'Model'), type: 'text', value: model.modelId },
				{ key: 'contextTokens', label: localize('webAgent.models.contextTokens', 'Context Tokens'), type: 'text', value: model.contextWindow !== undefined ? String(model.contextWindow) : '', description: localize('webAgent.models.contextTokensDesc', 'Maximum context window in tokens.') },
			],
		);
		if (!result.confirmed) {
			return;
		}
		const patch: Partial<WebAgentModelConfig> = {
			model: result.values.model.trim() || model.modelId,
			label: result.values.label.trim() || model.name,
		};
		const contextTokens = asOptionalNumber(result.values.contextTokens);
		if (contextTokens === undefined) {
			delete patch.contextTokens;
		} else {
			patch.contextTokens = contextTokens;
		}
		await this.safe(() => this.dataStore.updateModel(model.id, patch));
	}

	private async deleteModel(model: WebAgentModel): Promise<void> {
		const confirmed = await this.confirm(
			localize('webAgent.models.deleteModelTitle', 'Delete Model'),
			localize('webAgent.models.deleteModelMessage', 'Delete "{0}"?', model.name),
		);
		if (!confirmed) {
			return;
		}
		await this.safe(() => this.dataStore.removeModel(model.id));
	}

	// -------------------------------------------------------------------------
	// Shared dialogs
	// -------------------------------------------------------------------------

	private async confirm(title: string, message: string): Promise<boolean> {
		const result = await this.dialogService.confirm({ type: 'info', title, message, primaryButton: localize('webAgent.models.delete', 'Delete') });
		return result.confirmed;
	}

	private async safe(action: () => Promise<void>): Promise<void> {
		try {
			await action();
		} catch (error) {
			this.notificationService.error(error instanceof Error ? error : new Error(String(error)));
		}
	}

	/** 清空内嵌表单面板（释放控件并移除 DOM）。 */
	private clearForm(): void {
		this.formDisposables.clear();
		DOM.clearNode(this.formHost);
	}

	/**
	 * 打开一个内嵌表单面板（vscode 面板格式），等待用户提交/取消后返回各字段当前值。
	 * 面板渲染在 Models 内容区内（新增/编辑供应商与模型共用），不再是居中模态弹窗。
	 */
	private openFormPanel(title: string, fields: IFormField[]): Promise<IFormResult> {
		this.clearForm();
		const values: Record<string, string> = {};

		return new Promise<IFormResult>(resolve => {
			const panel = DOM.append(this.formHost, DOM.$('.web-agent-form-panel'));
			DOM.append(panel, DOM.$('.web-agent-form-heading')).textContent = title;
			const form = DOM.append(panel, DOM.$('.web-agent-form'));

			for (const field of fields) {
				const row = DOM.append(form, DOM.$('.web-agent-form-row'));
				const labels = DOM.append(row, DOM.$('.web-agent-form-labels'));
				DOM.append(labels, DOM.$('.web-agent-form-label')).textContent = field.label;
				if (field.description) {
					DOM.append(labels, DOM.$('.web-agent-form-description')).textContent = field.description;
				}
				const control = DOM.append(row, DOM.$('.web-agent-form-control'));
				if (field.type === 'select') {
					const options = field.options ?? [];
					const index = Math.max(0, options.findIndex(o => o.value === field.value));
					values[field.key] = options[index]?.value ?? '';
					const select = this.formDisposables.add(new SelectBox(
						options.map(o => ({ text: o.label })),
						index,
						this.contextViewService,
						{ ...defaultSelectBoxStyles },
						{ ariaLabel: field.label },
					));
					select.render(control);
					this.formDisposables.add(select.onDidSelect(event => {
						values[field.key] = options[event.index]?.value ?? values[field.key];
					}));
				} else if (field.type === 'boolean') {
					const checkbox = this.formDisposables.add(new Checkbox(field.label, field.value === 'true', defaultCheckboxStyles));
					control.appendChild(checkbox.domNode);
					values[field.key] = String(checkbox.checked);
					this.formDisposables.add(checkbox.onChange(() => {
						values[field.key] = String(checkbox.checked);
					}));
				} else {
					const input = this.formDisposables.add(new InputBox(
						control,
						this.contextViewService,
						{ ariaLabel: field.label, placeholder: field.placeholder, inputBoxStyles: { ...defaultInputBoxStyles } },
					));
					input.value = field.value ?? '';
					values[field.key] = field.value ?? '';
					this.formDisposables.add(input.onDidChange(text => {
						values[field.key] = text;
					}));
				}
			}

			const actions = DOM.append(panel, DOM.$('.web-agent-form-actions'));
			const saveButton = this.formDisposables.add(new Button(actions, { ...defaultButtonStyles }));
			saveButton.label = localize('webAgent.form.save', 'Save');
			this.formDisposables.add(saveButton.onDidClick(() => {
				const result: IFormResult = { confirmed: true, values: { ...values } };
				this.clearForm();
				resolve(result);
			}));
			const cancelButton = this.formDisposables.add(new Button(actions, { ...defaultButtonStyles, secondary: true }));
			cancelButton.label = localize('webAgent.form.cancel', 'Cancel');
			this.formDisposables.add(cancelButton.onDidClick(() => {
				this.clearForm();
				resolve({ confirmed: false, values: {} });
			}));

			// 面板可能超出可视区（内容区可滚动），将其带到可见位置。
			panel.scrollIntoView({ block: 'nearest' });
		});
	}
}
