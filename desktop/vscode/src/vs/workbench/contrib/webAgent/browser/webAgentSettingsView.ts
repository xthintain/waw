/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/webAgent.css';
import * as DOM from '../../../../base/browser/dom.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { SelectBox } from '../../../../base/browser/ui/selectBox/selectBox.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultCheckboxStyles, defaultInputBoxStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import {
	IWebAgentDataStore,
	IWebAgentSettingDescriptor,
	WEB_AGENT_SETTING_DESCRIPTORS,
} from '../common/webAgentData.js';

/**
 * Web-agent Settings view.
 *
 * Renders web-agent runtime configuration as an AI Customizations-style form:
 * a centered card with label/description rows and native VS Code controls
 * (SelectBox / Checkbox / InputBox). Data is read from and written to an
 * {@link IWebAgentDataStore} — currently {@link WebAgentMockDataStore} until
 * the integration line replaces it with the real web-agent backend.
 */
export class WebAgentSettingsView extends Disposable {
	private readonly container: HTMLElement;
	private readonly renderDisposables = this._register(new DisposableStore());

	constructor(
		parent: HTMLElement,
		private readonly dataStore: IWebAgentDataStore,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super();
		this.container = DOM.append(parent, DOM.$('.web-agent-settings'));
		this._register(this.dataStore.onDidChange(() => this.render()));
		this.render();
	}

	layout(): void {
		this.container.classList.toggle('narrow', this.container.clientWidth < 560);
	}

	private render(): void {
		this.renderDisposables.clear();
		DOM.clearNode(this.container);

		const content = DOM.append(this.container, DOM.$('.web-agent-settings-content'));
		DOM.append(content, DOM.$('h1')).textContent = localize('webAgent.settings.title', 'Web Agent Settings');
		DOM.append(content, DOM.$('p.web-agent-settings-intro')).textContent = localize(
			'webAgent.settings.intro',
			'Configure how the web-agent runs in this workspace: the folder it operates on, shell policy, and which model is used by default.',
		);

		const descriptors = this.getSettingDescriptors();
		const groups = [...new Set(descriptors.map(descriptor => this.getGroup(descriptor)))];
		for (const group of groups) {
			const section = DOM.append(content, DOM.$('.web-agent-settings-section'));
			DOM.append(section, DOM.$('h2')).textContent = group;
			const card = DOM.append(section, DOM.$('.web-agent-settings-card'));
			for (const descriptor of descriptors.filter(d => this.getGroup(d) === group)) {
				this.renderSetting(card, descriptor);
			}
		}
	}

	/** Extension point for the integration line to provide real descriptors. */
	protected getSettingDescriptors(): readonly IWebAgentSettingDescriptor[] {
		return WEB_AGENT_SETTING_DESCRIPTORS;
	}

	protected getGroup(_descriptor: IWebAgentSettingDescriptor): string {
		return localize('webAgent.settings.group.general', 'General');
	}

	private renderSetting(parent: HTMLElement, descriptor: IWebAgentSettingDescriptor): void {
		const row = DOM.append(parent, DOM.$('.web-agent-settings-row'));
		const labels = DOM.append(row, DOM.$('.web-agent-settings-labels'));
		DOM.append(labels, DOM.$('.web-agent-settings-label')).textContent = descriptor.title;
		if (descriptor.description) {
			DOM.append(labels, DOM.$('.web-agent-settings-description')).textContent = descriptor.description;
		}

		const value = this.dataStore.getSetting(descriptor.key);
		if (descriptor.type === 'select') {
			const options = this.resolveSelectOptions(descriptor);
			const selected = Math.max(0, options.findIndex(option => option.value === value));
			const selectContainer = DOM.append(row, DOM.$('.web-agent-settings-select'));
			const select = this.renderDisposables.add(new SelectBox(
				options.map(option => ({ text: option.label })),
				selected,
				this.contextViewService,
				{ ...defaultSelectBoxStyles },
				{ ariaLabel: descriptor.title },
			));
			select.render(selectContainer);
			this.renderDisposables.add(select.onDidSelect(event => {
				void this.save(descriptor.key, options[event.index]?.value);
			}));
		} else if (descriptor.type === 'boolean') {
			const checkbox = this.renderDisposables.add(new Checkbox(descriptor.title, value === true, defaultCheckboxStyles));
			const checkboxContainer = DOM.append(row, DOM.$('.web-agent-settings-checkbox'));
			checkboxContainer.appendChild(checkbox.domNode);
			this.renderDisposables.add(checkbox.onChange(() => {
				void this.save(descriptor.key, checkbox.checked);
			}));
		} else {
			const input = this.renderDisposables.add(new InputBox(
				DOM.append(row, DOM.$('.web-agent-settings-input')),
				this.contextViewService,
				{ ariaLabel: descriptor.title, placeholder: descriptor.placeholder, inputBoxStyles: { ...defaultInputBoxStyles } },
			));
			input.value = typeof value === 'string' ? value : '';
			this.renderDisposables.add(input.onDidChange(text => {
				void this.save(descriptor.key, text);
			}));
		}
	}

	private resolveSelectOptions(descriptor: IWebAgentSettingDescriptor): { label: string; value: string }[] {
		if (descriptor.options && descriptor.options.length > 0) {
			return descriptor.options;
		}
		// Fall back to the current model catalog for the "default model" picker.
		const defaultModel = this.dataStore.settings.defaultModel;
		return [defaultModel].map(value => ({ label: value, value }));
	}

	private async save(key: string, value: unknown): Promise<void> {
		try {
			await this.dataStore.setSetting(key, value);
		} catch (error) {
			this.notificationService.error(error instanceof Error ? error : new Error(String(error)));
		}
	}
}
