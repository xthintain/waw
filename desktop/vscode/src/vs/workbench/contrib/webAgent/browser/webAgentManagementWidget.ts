/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/webAgent.css';
import * as DOM from '../../../../base/browser/dom.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWebAgentDataStore } from '../common/webAgentData.js';
import { WebAgentSettingsView } from './webAgentSettingsView.js';
import { WebAgentModelsView } from './webAgentModelsView.js';

/** 该 widget 内的两个面板：设置 / 模型。 */
type WebAgentPane = 'settings' | 'models';

/**
 * Hosts the web-agent Settings + Models panels behind a top tab toggle. Both
 * panels share the same {@link IWebAgentDataStore} (read/write `config.json`),
 * and are lazily created on first activation. Mounted by the AI Customizations
 * "Harness Settings" section.
 */
export class WebAgentManagementWidget extends Disposable {
	private readonly container: HTMLElement;
	private readonly renderDisposables = this._register(new DisposableStore());
	private contentContainer!: HTMLElement;
	private settingsTab!: HTMLElement;
	private modelsTab!: HTMLElement;
	private activePane: WebAgentPane = 'settings';

	constructor(
		parent: HTMLElement,
		private readonly dataStore: IWebAgentDataStore,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
		this.container = DOM.append(parent, DOM.$('.web-agent-management'));
		this.renderShell();
	}

	private renderShell(): void {
		const nav = DOM.append(this.container, DOM.$('.web-agent-management-nav'));
		this.settingsTab = DOM.append(nav, DOM.$('button.web-agent-management-tab'));
		this.settingsTab.textContent = localize('webAgent.tab.settings', 'Settings');
		this._register(DOM.addDisposableListener(this.settingsTab, DOM.EventType.CLICK, () => this.showPane('settings')));
		this.modelsTab = DOM.append(nav, DOM.$('button.web-agent-management-tab'));
		this.modelsTab.textContent = localize('webAgent.tab.models', 'Models');
		this._register(DOM.addDisposableListener(this.modelsTab, DOM.EventType.CLICK, () => this.showPane('models')));

		this.contentContainer = DOM.append(this.container, DOM.$('.web-agent-management-content'));
		this.showPane('settings');
	}

	private showPane(pane: WebAgentPane): void {
		this.activePane = pane;
		this.settingsTab.classList.toggle('active', pane === 'settings');
		this.modelsTab.classList.toggle('active', pane === 'models');

		this.renderDisposables.clear();
		DOM.clearNode(this.contentContainer);
		const container = DOM.append(this.contentContainer, DOM.$('.web-agent-management-pane'));
		if (pane === 'settings') {
			this.renderDisposables.add(this.instantiationService.createInstance(WebAgentSettingsView, container, this.dataStore));
		} else {
			this.renderDisposables.add(this.instantiationService.createInstance(WebAgentModelsView, container, this.dataStore));
		}
	}

	layout(dimension: { width: number; height: number }): void {
		this.container.style.height = `${dimension.height}px`;
		// Re-run narrow layout on the active view's root so cards wrap correctly.
		const pane = this.activePane === 'models'
			? this.contentContainer.querySelector('.web-agent-models')
			: this.contentContainer.querySelector('.web-agent-settings');
		if (pane) {
			pane.classList.toggle('narrow', this.container.clientWidth < 560);
		}
	}
}
