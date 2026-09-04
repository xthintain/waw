/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/webAgent.css';
import * as DOM from '../../../../base/browser/dom.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWebAgentDataStore } from '../common/webAgentData.js';
import { WebAgentSettingsView } from './webAgentSettingsView.js';

/**
 * Hosts the web-agent Settings view. Models are managed by the native VS Code
 * Models section (via the agent-host language model provider, which surfaces
 * the web-agent's configured providers/models), so this widget renders only the
 * Settings form. Mounted by the AI Customizations "Harness Settings" section.
 */
export class WebAgentManagementWidget extends Disposable {
	private readonly container: HTMLElement;
	private readonly renderDisposables = this._register(new DisposableStore());
	private contentContainer!: HTMLElement;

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
		this.contentContainer = DOM.append(this.container, DOM.$('.web-agent-management-content'));
		this.showPane();
	}

	private showPane(): void {
		DOM.clearNode(this.contentContainer);
		this.renderDisposables.clear();
		const container = DOM.append(this.contentContainer, DOM.$('.web-agent-management-pane'));
		this.renderDisposables.add(this.instantiationService.createInstance(WebAgentSettingsView, container, this.dataStore));
	}

	layout(dimension: { width: number; height: number }): void {
		this.container.style.height = `${dimension.height}px`;
		// Re-run narrow layout on the view's root so cards wrap correctly.
		const pane = this.contentContainer.querySelector('.web-agent-settings');
		if (pane) {
			pane.classList.toggle('narrow', this.container.clientWidth < 560);
		}
	}

}
