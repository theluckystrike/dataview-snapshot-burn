import { type App, Modal, Notice, Setting } from 'obsidian';
import type DataviewSnapshotBurnPlugin from './main';
import type { BatchNotePlan, PropertyRefreshRule, RefreshTrigger } from './types';

export class DiffPreviewModal extends Modal {
	private readonly plans: BatchNotePlan[];
	private readonly heading: string;
	private readonly onConfirm: () => Promise<void>;

	constructor(app: App, heading: string, plans: BatchNotePlan[], onConfirm: () => Promise<void>) {
		super(app);
		this.heading = heading;
		this.plans = plans;
		this.onConfirm = onConfirm;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.modalEl.addClass('dvb-diff-modal');
		this.setTitle(this.heading);

		const totalAdded = this.plans.reduce((sum, p) => sum + p.diff.added, 0);
		const totalRemoved = this.plans.reduce((sum, p) => sum + p.diff.removed, 0);
		contentEl.createEl('p', {
			cls: 'dvb-muted',
			text: `${this.plans.length} note(s) will be updated (+${totalAdded} / -${totalRemoved} lines).`,
		});

		const list = contentEl.createDiv({ cls: 'dvb-diff-list' });
		for (const plan of this.plans) {
			const card = list.createDiv({ cls: 'dvb-diff-card' });
			card.createDiv({
				cls: 'dvb-diff-file',
				text: `${plan.path} (+${plan.diff.added} / -${plan.diff.removed})`,
			});
			const pre = card.createEl('pre', { cls: 'dvb-diff-pre' });
			const changedIndices = new Set<number>();
			for (let idx = 0; idx < plan.diff.lines.length; idx++) {
				if (plan.diff.lines[idx]?.kind !== 'context') {
					for (let c = Math.max(0, idx - 1); c <= Math.min(plan.diff.lines.length - 1, idx + 1); c++) {
						changedIndices.add(c);
					}
				}
			}
			for (let idx = 0; idx < plan.diff.lines.length; idx++) {
				if (!changedIndices.has(idx)) continue;
				const line = plan.diff.lines[idx]!;
				const prefix = line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  ';
				const cls = line.kind === 'added' ? 'dvb-diff-added' : line.kind === 'removed' ? 'dvb-diff-removed' : 'dvb-diff-context';
				pre.createDiv({ cls, text: `${prefix}${line.text}` });
			}
		}

		const actions = contentEl.createDiv({ cls: 'dvb-modal-actions' });
		const cancelBtn = actions.createEl('button', { text: 'Cancel' });
		cancelBtn.addEventListener('click', () => this.close());

		const applyBtn = actions.createEl('button', { text: 'Apply snapshot updates', cls: 'mod-cta' });
		applyBtn.addEventListener('click', () => {
			applyBtn.disabled = true;
			void this.onConfirm()
				.then(() => this.close())
				.catch((err: unknown) => {
					applyBtn.disabled = false;
					new Notice(err instanceof Error ? err.message : 'Failed to apply snapshot updates.');
				});
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export class BatchBurnModal extends Modal {
	private readonly plugin: DataviewSnapshotBurnPlugin;
	private scopeType: 'folder' | 'tag' = 'folder';
	private scopeValue = '';
	private mode: 'burn-all' | 'refresh-only' = 'burn-all';
	private previewBeforeApply = true;
	private statusEl: HTMLElement | null = null;
	private resultsEl: HTMLElement | null = null;
	private scanBtn: HTMLButtonElement | null = null;
	private runBtn: HTMLButtonElement | null = null;
	private busy = false;
	private closed = false;
	private currentPlans: BatchNotePlan[] = [];
	private lastScanKey: string | null = null;

	constructor(app: App, plugin: DataviewSnapshotBurnPlugin) {
		super(app);
		this.plugin = plugin;
	}

	private currentScanKey(): string {
		return `${this.scopeType}|${this.scopeValue.trim()}|${this.mode}`;
	}

	private invalidateScan(): void {
		this.currentPlans = [];
		this.lastScanKey = null;
		if (this.resultsEl) this.resultsEl.empty();
		if (this.statusEl) this.statusEl.textContent = 'Scope changed. Select Scan notes to refresh the preview.';
	}

	private setBusy(flag: boolean): void {
		this.busy = flag;
		if (this.scanBtn) this.scanBtn.disabled = flag;
		if (this.runBtn) this.runBtn.disabled = flag;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.modalEl.addClass('dvb-batch-modal');
		this.setTitle('Batch burn or refresh vault snapshots');
		contentEl.createEl('p', {
			cls: 'dvb-muted',
			text: 'Scan notes inside a folder prefix or carrying a tag, then burn or refresh their Dataview snapshots in one step.',
		});

		new Setting(contentEl)
			.setName('Scope type')
			.setDesc('Filter target notes by folder prefix or tag.')
			.addDropdown((dd) =>
				dd
					.addOption('folder', 'Folder prefix')
					.addOption('tag', 'Tag')
					.setValue(this.scopeType)
					.onChange((val) => {
						this.scopeType = val === 'tag' ? 'tag' : 'folder';
						this.invalidateScan();
					}),
			);

		new Setting(contentEl)
			.setName('Folder or tag filter')
			.setDesc('Leave blank to scan the whole vault. Example: Projects or #project.')
			.addText((text) =>
				text
					.setPlaceholder('Projects or #project')
					.setValue(this.scopeValue)
					.onChange((val) => {
						this.scopeValue = val;
						this.invalidateScan();
					}),
			);

		new Setting(contentEl)
			.setName('Batch action')
			.setDesc('Burn all Dataview queries in matched notes, or only refresh existing snapshots.')
			.addDropdown((dd) =>
				dd
					.addOption('burn-all', 'Burn and refresh all queries')
					.addOption('refresh-only', 'Refresh existing snapshots only')
					.setValue(this.mode)
					.onChange((val) => {
						this.mode = val === 'refresh-only' ? 'refresh-only' : 'burn-all';
						this.invalidateScan();
					}),
			);

		new Setting(contentEl)
			.setName('Preview diff before overwriting')
			.setDesc('Open the diff preview modal before modifying matched notes.')
			.addToggle((toggle) =>
				toggle.setValue(this.previewBeforeApply).onChange((val) => {
					this.previewBeforeApply = val;
				}),
			);

		this.statusEl = contentEl.createEl('p', { cls: 'dvb-muted', text: 'Select Scan notes to preview affected files.' });
		this.resultsEl = contentEl.createDiv({ cls: 'dvb-batch-results' });

		const actions = contentEl.createDiv({ cls: 'dvb-modal-actions' });
		this.scanBtn = actions.createEl('button', { text: 'Scan notes' });
		this.scanBtn.addEventListener('click', () => {
			if (!this.busy) void this.runScan();
		});

		this.runBtn = actions.createEl('button', { text: 'Run batch update', cls: 'mod-cta' });
		this.runBtn.addEventListener('click', () => {
			if (!this.busy) void this.executeBatch();
		});
	}

	private async runScan(): Promise<void> {
		this.setBusy(true);
		const scanKey = this.currentScanKey();
		try {
			if (this.statusEl) this.statusEl.textContent = 'Scanning vault notes...';
			const plans = await this.plugin.planBatchBurn(this.scopeType, this.scopeValue, this.mode);
			if (this.closed || scanKey !== this.currentScanKey()) return;
			this.currentPlans = plans;
			this.lastScanKey = scanKey;
			if (this.statusEl) {
				this.statusEl.textContent =
					this.currentPlans.length === 0
						? 'No notes require snapshot updates for this scope.'
						: `Found ${this.currentPlans.length} note(s) ready to update.`;
			}
			if (this.resultsEl) {
				this.resultsEl.empty();
				for (const plan of this.currentPlans) {
					this.resultsEl.createDiv({
						cls: 'dvb-batch-row',
						text: `${plan.path} (${plan.burnedCount} snapshot(s), +${plan.diff.added} / -${plan.diff.removed})`,
					});
				}
			}
		} catch (err: unknown) {
			if (!this.closed) new Notice(err instanceof Error ? err.message : 'Failed to scan vault notes.');
		} finally {
			this.setBusy(false);
		}
	}

	private async executeBatch(): Promise<void> {
		this.setBusy(true);
		try {
			const scanKey = this.currentScanKey();
			if (this.lastScanKey !== scanKey) {
				const plans = await this.plugin.planBatchBurn(this.scopeType, this.scopeValue, this.mode);
				if (this.closed) return;
				this.currentPlans = plans;
				this.lastScanKey = scanKey;
			}
			if (this.closed) return;
			if (this.currentPlans.length === 0) {
				new Notice('No notes require snapshot updates.');
				return;
			}
			const plans = this.currentPlans;
			if (this.previewBeforeApply) {
				this.close();
				new DiffPreviewModal(this.app, 'Batch snapshot diff preview', plans, async () => {
					await this.plugin.applyBatchPlans(plans, 'Batch snapshot update');
				}).open();
				return;
			}
			await this.plugin.applyBatchPlans(plans, 'Batch snapshot update');
			this.close();
		} catch (err: unknown) {
			if (!this.closed) new Notice(err instanceof Error ? err.message : 'Failed to run batch update.');
		} finally {
			this.setBusy(false);
		}
	}

	onClose(): void {
		this.closed = true;
		this.contentEl.empty();
	}
}

export class RefreshRulesModal extends Modal {
	private readonly plugin: DataviewSnapshotBurnPlugin;
	private newProp = '';
	private newVal = 'true';
	private newTrigger: RefreshTrigger = 'on-save';
	private newInterval = 15;

	constructor(app: App, plugin: DataviewSnapshotBurnPlugin) {
		super(app);
		this.plugin = plugin;
	}

	onOpen(): void {
		this.render();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.modalEl.addClass('dvb-rules-modal');
		this.setTitle('Auto-refresh property rules');
		contentEl.createEl('p', {
			cls: 'dvb-muted',
			text: 'Automatically refresh burned snapshots when a note matches a YAML frontmatter property rule.',
		});

		const list = contentEl.createDiv({ cls: 'dvb-rules-list' });
		if (this.plugin.settings.refreshRules.length === 0) {
			list.createEl('p', { cls: 'dvb-muted', text: 'No refresh rules configured yet.' });
		}
		for (const rule of this.plugin.settings.refreshRules) {
			const desc =
				rule.trigger === 'interval'
					? `Every ${rule.intervalMinutes} min when ${rule.property} = ${rule.value || '*'}`
					: `On save when ${rule.property} = ${rule.value || '*'}`;
			new Setting(list)
				.setName(`${rule.property}: ${rule.value || '*'}`)
				.setDesc(desc)
				.addToggle((toggle) =>
					toggle.setValue(rule.enabled).onChange((val) => {
						rule.enabled = val;
						void this.plugin.saveSettings();
					}),
				)
				.addButton((btn) =>
					btn.setButtonText('Remove').onClick(() => {
						this.plugin.settings.refreshRules = this.plugin.settings.refreshRules.filter((r) => r.id !== rule.id);
						void this.plugin.saveSettings().then(() => this.render());
					}),
				);
		}

		contentEl.createEl('h3', { text: 'Add rule' });

		new Setting(contentEl).setName('Frontmatter property').addText((t) =>
			t
				.setPlaceholder('dv-auto-burn')
				.setValue(this.newProp)
				.onChange((v) => {
					this.newProp = v;
				}),
		);

		new Setting(contentEl)
			.setName('Expected value')
			.setDesc('Use * to match any truthy value.')
			.addText((t) =>
				t
					.setPlaceholder('true')
					.setValue(this.newVal)
					.onChange((v) => {
						this.newVal = v;
					}),
			);

		new Setting(contentEl).setName('Trigger').addDropdown((dd) =>
			dd
				.addOption('on-save', 'On note save')
				.addOption('interval', 'Scheduled interval')
				.setValue(this.newTrigger)
				.onChange((v) => {
					this.newTrigger = v === 'interval' ? 'interval' : 'on-save';
				}),
		);

		new Setting(contentEl)
			.setName('Interval minutes')
			.setDesc('Used when trigger is scheduled interval (1 to 1440 minutes).')
			.addText((t) =>
				t
					.setPlaceholder('15')
					.setValue(String(this.newInterval))
					.onChange((v) => {
						const parsed = Number.parseInt(v, 10);
						if (Number.isFinite(parsed)) {
							this.newInterval = Math.max(1, Math.min(1440, parsed));
						}
					}),
			);

		const actions = contentEl.createDiv({ cls: 'dvb-modal-actions' });
		const addBtn = actions.createEl('button', { text: 'Add refresh rule', cls: 'mod-cta' });
		addBtn.addEventListener('click', () => {
			const prop = this.newProp.trim();
			if (prop.length === 0) {
				new Notice('Enter a frontmatter property name.');
				return;
			}
			const next: PropertyRefreshRule = {
				id: `rule-${Date.now()}`,
				property: prop,
				value: this.newVal.trim() || '*',
				trigger: this.newTrigger,
				intervalMinutes: Math.max(1, Math.min(1440, this.newInterval)),
				enabled: true,
			};
			this.plugin.settings.refreshRules.push(next);
			this.newProp = '';
			void this.plugin.saveSettings().then(() => this.render());
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export class ExportCleanModal extends Modal {
	private readonly noteName: string;
	private readonly cleanMarkdown: string;
	private readonly onSaveAsFile: (content: string) => Promise<void>;

	constructor(app: App, noteName: string, cleanMarkdown: string, onSaveAsFile: (content: string) => Promise<void>) {
		super(app);
		this.noteName = noteName;
		this.cleanMarkdown = cleanMarkdown;
		this.onSaveAsFile = onSaveAsFile;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.modalEl.addClass('dvb-export-modal');
		this.setTitle('Export clean Markdown');
		contentEl.createEl('p', {
			cls: 'dvb-muted',
			text: `Comment markers removed for ${this.noteName}. Copy to clipboard or save as a new note.`,
		});

		const pre = contentEl.createEl('pre', { cls: 'dvb-export-pre' });
		pre.createEl('code', { text: this.cleanMarkdown });

		const actions = contentEl.createDiv({ cls: 'dvb-modal-actions' });
		const copyBtn = actions.createEl('button', { text: 'Copy clean Markdown' });
		copyBtn.addEventListener('click', () => {
			if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
				new Notice('Clipboard access is not available.');
				return;
			}
			void navigator.clipboard.writeText(this.cleanMarkdown).then(
				() => new Notice('Clean Markdown copied to clipboard.'),
				() => new Notice('Could not copy to clipboard.'),
			);
		});

		const saveBtn = actions.createEl('button', { text: 'Save as clean note', cls: 'mod-cta' });
		saveBtn.addEventListener('click', () => {
			saveBtn.disabled = true;
			void this.onSaveAsFile(this.cleanMarkdown)
				.then(() => this.close())
				.catch((err: unknown) => {
					saveBtn.disabled = false;
					new Notice(err instanceof Error ? err.message : 'Failed to save clean note.');
				});
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
