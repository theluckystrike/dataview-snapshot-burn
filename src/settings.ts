import { type App, PluginSettingTab, type Setting, type SettingDefinitionItem } from 'obsidian';
import { sponsorsSettingItemsWithWhatPro } from './license/github-obsidian';
import { helloSettingItems } from './hello/settings';
import type DataviewSnapshotBurnPlugin from './main';
import { PRO_UI, proGoUrl } from './pro';
import type { DataviewSnapshotBurnSettings, PropertyRefreshRule, RefreshTrigger, SnapshotPlacement } from './types';

export const DEFAULT_REFRESH_RULES: PropertyRefreshRule[] = [
	{
		id: 'default-auto-burn',
		property: 'dv-auto-burn',
		value: 'true',
		trigger: 'on-save',
		intervalMinutes: 15,
		enabled: true,
	},
];

export const DEFAULT_SETTINGS: DataviewSnapshotBurnSettings = {
	placement: 'below',
	includeTimestamp: true,
	preferDataviewApi: true,
	showStatusBar: true,
	stripLiveQueriesOnExport: true,
	refreshRules: DEFAULT_REFRESH_RULES,
};

function parseRule(raw: unknown, index: number): PropertyRefreshRule | null {
	if (!raw || typeof raw !== 'object') return null;
	const r = raw as Record<string, unknown>;
	const property = typeof r.property === 'string' ? r.property.trim() : '';
	if (property.length === 0) return null;
	const id = typeof r.id === 'string' && r.id.trim().length > 0 ? r.id.trim() : `rule-${index + 1}`;
	const value = typeof r.value === 'string' ? r.value.trim() : 'true';
	const trigger: RefreshTrigger = r.trigger === 'interval' ? 'interval' : 'on-save';
	const rawMinutes = typeof r.intervalMinutes === 'number' && Number.isFinite(r.intervalMinutes) ? r.intervalMinutes : 15;
	const intervalMinutes = Math.max(1, Math.min(1440, Math.round(rawMinutes)));
	return {
		id,
		property,
		value,
		trigger,
		intervalMinutes,
		enabled: r.enabled !== false,
	};
}

export function normalizeSettings(
	saved: Partial<DataviewSnapshotBurnSettings> | null | undefined,
): DataviewSnapshotBurnSettings {
	const s = (saved ?? {}) as Record<string, unknown>;
	const placement: SnapshotPlacement = s.placement === 'replace' ? 'replace' : 'below';

	let refreshRules: PropertyRefreshRule[];
	if (Array.isArray(s.refreshRules)) {
		refreshRules = [];
		const seenIds = new Set<string>();
		for (let i = 0; i < s.refreshRules.length; i++) {
			const parsed = parseRule(s.refreshRules[i], i);
			if (parsed && !seenIds.has(parsed.id)) {
				seenIds.add(parsed.id);
				refreshRules.push(parsed);
			}
		}
	} else {
		refreshRules = DEFAULT_REFRESH_RULES.map((r) => ({ ...r }));
	}

	return {
		placement,
		includeTimestamp:
			typeof s.includeTimestamp === 'boolean' ? s.includeTimestamp : DEFAULT_SETTINGS.includeTimestamp,
		preferDataviewApi:
			typeof s.preferDataviewApi === 'boolean' ? s.preferDataviewApi : DEFAULT_SETTINGS.preferDataviewApi,
		showStatusBar: typeof s.showStatusBar === 'boolean' ? s.showStatusBar : DEFAULT_SETTINGS.showStatusBar,
		stripLiveQueriesOnExport:
			typeof s.stripLiveQueriesOnExport === 'boolean'
				? s.stripLiveQueriesOnExport
				: DEFAULT_SETTINGS.stripLiveQueriesOnExport,
		refreshRules,
	};
}

function renderUpgradeCard(setting: Setting, plugin: DataviewSnapshotBurnPlugin): void {
	setting.setName('Upgrade to Pro');
	setting.setDesc('Unlock vault-wide batch burn, diff previews, property refresh rules, clean export, and undo history.');
	setting.settingEl.addClass('dvb-pro-card-row');
	const card = setting.controlEl.createDiv({ cls: 'dvb-pro-card' });
	const link = card.createEl('a', {
		text: 'View Pro options',
		href: proGoUrl('settings'),
		cls: 'dvb-pro-card-link',
	});
	link.setAttr('target', '_blank');
	link.setAttr('rel', 'noopener noreferrer');
	const demoBtn = card.createEl('button', { text: 'What Pro adds', cls: 'dvb-pro-card-btn' });
	demoBtn.addEventListener('click', () => {
		plugin.openWhatPro();
	});
}

export class DataviewSnapshotBurnSettingTab extends PluginSettingTab {
	declare plugin: DataviewSnapshotBurnPlugin;

	constructor(app: App, plugin: DataviewSnapshotBurnPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		return [...this.productSettingDefinitions(), ...helloSettingItems()];
	}

	productSettingDefinitions(): SettingDefinitionItem[] {
		const p = this.plugin;
		const items: SettingDefinitionItem[] = [
			{
				name: 'Snapshot placement',
				desc: 'Keep the live Dataview code block above the static snapshot, or freeze the query inside an HTML comment.',
				control: {
					type: 'dropdown',
					key: 'placement',
					defaultValue: DEFAULT_SETTINGS.placement,
					options: {
						below: 'Keep live query above snapshot',
						replace: 'Freeze query inside HTML comment',
					},
				},
			},
			{
				name: 'Include update timestamp',
				desc: 'Write an ISO timestamp into the opening HTML comment marker when a snapshot is burned or refreshed.',
				control: {
					type: 'toggle',
					key: 'includeTimestamp',
					defaultValue: DEFAULT_SETTINGS.includeTimestamp,
				},
			},
			{
				name: 'Prefer Dataview API when available',
				desc: 'Use the installed Dataview plugin API first and fall back automatically to the built-in local evaluator.',
				control: {
					type: 'toggle',
					key: 'preferDataviewApi',
					defaultValue: DEFAULT_SETTINGS.preferDataviewApi,
				},
			},
			{
				name: 'Show status bar indicator',
				desc: 'Display the active note query and snapshot counts in the status bar with one-click refresh.',
				control: {
					type: 'toggle',
					key: 'showStatusBar',
					defaultValue: DEFAULT_SETTINGS.showStatusBar,
				},
			},
			{
				type: 'group',
				heading: 'Vault automation (Pro)',
				items: [
					{
						name: 'Strip live query blocks on clean export',
						desc: 'Remove paired live Dataview fences in addition to HTML comment markers during clean Markdown export (Pro).',
						control: {
							type: 'toggle',
							key: 'stripLiveQueriesOnExport',
							defaultValue: DEFAULT_SETTINGS.stripLiveQueriesOnExport,
						},
					},
					{
						name: 'Batch burn or refresh vault',
						desc: 'Scan and update Dataview snapshots across a folder prefix or tag (Pro).',
						action: () => {
							p.openBatchBurnModal();
						},
					},
					{
						name: 'Preview snapshot diff',
						desc: 'Inspect added and removed lines before overwriting snapshots in the active note (Pro).',
						action: () => {
							void p.openActiveDiffPreview();
						},
					},
					{
						name: 'Manage auto-refresh rules',
						desc: `Configure on-save or scheduled refresh rules by note property (${p.settings.refreshRules.length} configured, Pro).`,
						action: () => {
							p.openRefreshRulesModal();
						},
					},
					{
						name: 'Export clean Markdown',
						desc: 'Copy or save the active note without HTML snapshot markers (Pro).',
						action: () => {
							void p.openExportCleanModal();
						},
					},
				],
			},
		];

		if (!p.isProActive()) {
			items.push({
				name: 'Upgrade to Pro',
				render: (setting: Setting) => renderUpgradeCard(setting, p),
			});
		}

		if (p.pro) {
			items.push(...sponsorsSettingItemsWithWhatPro(p.pro, PRO_UI, () => p.openWhatPro()));
		}
		return items;
	}

	getControlValue(key: string): unknown {
		return (this.plugin.settings as unknown as Record<string, unknown>)[key];
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		await this.plugin.setSetting(key, value);
	}
}
