import { type EventRef, MarkdownView, Notice, Plugin, TFile } from 'obsidian';
import type { SponsorsManager } from './license/index';
import { WHAT_PRO_TITLE, createGitHubSponsors, type WhatProModal } from './license/github-obsidian';
import { setupHello } from './hello/index';
import WHATS_NEW from './whats-new.json';
import {
	applyVaultBatchPlans,
	type AutomationHost,
	type CachedFrontmatterState,
	planVaultBatchBurn,
	runAutoRefreshOnSave,
	runScheduledIntervalRules,
} from './automation';
import {
	addSelfExclusionToDql,
	buildVaultNoteRecord,
	collectTaskPathsFromValues,
	evaluateLocalDql,
	extractTagsFromContent,
	isTaskDqlQuery,
	normalizeFolderPath,
	renderDataviewTaskValues,
} from './dql';
import { BatchBurnModal, DiffPreviewModal, ExportCleanModal, RefreshRulesModal } from './modals';
import { bindPro, bindWhatPro, isPro, onProChange, proNotice, SPONSORS } from './pro';
import { DEFAULT_SETTINGS, DataviewSnapshotBurnSettingTab, normalizeSettings } from './settings';
import {
	burnMarkdownContent,
	computeLineDiff,
	countNoteBlocks,
	exportCleanMarkdown,
	refreshSnapshotsOnly,
	scanSnapshotRegions,
	type SnapshotRegion,
	unfreezeMarkdownContent,
} from './snapshot';
import type { BatchNotePlan, DataviewSnapshotBurnSettings, DqlEvalResult, VaultNoteRecord } from './types';
import { UndoStack } from './undo';
import { openWhatPro } from './what-pro';

const PRO_TICK_MS = 6 * 60 * 60 * 1000;
const STATUS_DEBOUNCE_MS = 180;
const AUTO_REFRESH_DEBOUNCE_MS = 1200;
const RULE_TICK_MS = 60 * 1000;

interface DataviewApiLike {
	queryMarkdown?: (source: string, sourcePath?: string) => Promise<{ successful: boolean; value?: string; error?: string }>;
	query?: (source: string, sourcePath?: string) => Promise<{ successful: boolean; value?: { type?: string; values?: unknown[] }; error?: string }>;
	index?: { initialized?: boolean };
}

export default class DataviewSnapshotBurnPlugin extends Plugin {
	settings: DataviewSnapshotBurnSettings = {
		...DEFAULT_SETTINGS,
		refreshRules: DEFAULT_SETTINGS.refreshRules.map((r) => ({ ...r })),
	};
	pro: SponsorsManager | null = null;
	readonly undoStack = new UndoStack();
	private settingTab: DataviewSnapshotBurnSettingTab | null = null;
	private statusBarEl: HTMLElement | null = null;
	private statusTimer: number | null = null;
	private selfWritingPaths = new Set<string>();
	private selfWriteTimers = new Map<string, number>();
	private autoRefreshTimers = new Map<string, number>();
	private inFlightPaths = new Set<string>();
	private intervalRunning = false;
	private lastIntervalRun = new Map<string, number>();
	private lastEditAt = new Map<string, number>();
	private recordCache = new Map<string, { mtime: number; hasTasks: boolean; record: VaultNoteRecord }>();
	private metadataResolved = false;
	private dataviewReady = false;

	async onload(): Promise<void> {
		setupHello(this, WHATS_NEW);
		await this.loadSettings();

		const startNow = Date.now();
		for (const rule of this.settings.refreshRules) {
			if (rule.trigger === 'interval') this.lastIntervalRun.set(rule.id, startNow);
		}

		const pro = createGitHubSponsors(this.app, this.manifest.id, SPONSORS, this);
		pro.init();
		this.pro = pro;
		bindPro(pro);
		bindWhatPro(() => this.openWhatPro());
		this.register(
			onProChange(() => {
				this.settingTab?.update();
				this.scheduleStatusRefresh();
			}),
		);

		this.settingTab = new DataviewSnapshotBurnSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);

		this.statusBarEl = this.addStatusBarItem();
		this.statusBarEl.addClass('dvb-status-bar');
		this.statusBarEl.setAttr('aria-label', 'Click to burn or refresh Dataview snapshots in active note');
		this.registerDomEvent(this.statusBarEl, 'click', () => void this.handleStatusBarClick());

		this.addRibbonIcon('flame', 'Burn all queries in active note', () => void this.burnActiveNote(false));

		this.addCommand({ id: 'burn-query-at-cursor', name: 'Burn query at cursor', callback: () => void this.burnActiveNote(true) });
		this.addCommand({ id: 'burn-all-in-active-note', name: 'Burn all queries in active note', callback: () => void this.burnActiveNote(false) });
		this.addCommand({ id: 'refresh-active-note', name: 'Refresh snapshots in active note', callback: () => void this.refreshActiveNote() });
		this.addCommand({ id: 'unfreeze-active-note', name: 'Unfreeze burned snapshots in active note', callback: () => void this.unfreezeActiveNote() });
		this.addCommand({ id: 'batch-burn-vault', name: 'Batch burn or refresh vault snapshots', callback: () => this.openBatchBurnModal() });
		this.addCommand({ id: 'preview-snapshot-diff', name: 'Preview snapshot diff before updating', callback: () => void this.openActiveDiffPreview() });
		this.addCommand({ id: 'manage-refresh-rules', name: 'Manage auto-refresh property rules', callback: () => this.openRefreshRulesModal() });
		this.addCommand({ id: 'export-clean-markdown', name: 'Export clean Markdown without markers', callback: () => void this.openExportCleanModal() });
		this.addCommand({ id: 'undo-last-snapshot-update', name: 'Undo last snapshot update', callback: () => void this.undoLastSnapshotUpdate() });
		this.addCommand({ id: 'what-pro-adds', name: WHAT_PRO_TITLE, callback: () => this.openWhatPro() });

		try {
			if (typeof this.app.metadataCache?.on === 'function') {
				const resolvedRef = this.app.metadataCache.on('resolved', () => {
					this.metadataResolved = true;
				});
				if (resolvedRef) this.registerEvent(resolvedRef);
				const dvRef = (this.app.metadataCache as unknown as { on(name: string, cb: () => void): EventRef | undefined }).on(
					'dataview:index-ready',
					() => {
						this.dataviewReady = true;
					},
				);
				if (dvRef) this.registerEvent(dvRef);
			}
			if ((this.app.metadataCache as unknown as { resolved?: boolean } | undefined)?.resolved === true) {
				this.metadataResolved = true;
			}
		} catch {
			// MetadataCache may be minimal in test environments.
		}

		this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.scheduleStatusRefresh()));
		this.registerEvent(this.app.workspace.on('file-open', () => this.scheduleStatusRefresh()));
		this.registerEvent(
			this.app.vault.on('modify', (file) => {
				if (!(file instanceof TFile) || file.extension !== 'md') return;
				this.recordCache.delete(file.path);
				if (this.app.workspace.getActiveFile()?.path === file.path) this.scheduleStatusRefresh();
				if (!this.selfWritingPaths.has(file.path)) {
					this.lastEditAt.set(file.path, Date.now());
					this.scheduleAutoRefreshOnSave(file);
				}
			}),
		);
		this.registerEvent(
			this.app.vault.on('delete', (file) => {
				this.recordCache.delete(file.path);
				this.lastEditAt.delete(file.path);
			}),
		);
		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => {
				this.recordCache.delete(oldPath);
				this.recordCache.delete(file.path);
			}),
		);

		this.registerInterval(window.setInterval(() => void this.runIntervalRules(), RULE_TICK_MS));
		this.app.workspace.onLayoutReady(() => {
			void pro.refresh();
			this.scheduleStatusRefresh();
		});
		this.registerInterval(window.setInterval(() => void pro.refresh(), PRO_TICK_MS));
	}

	onunload(): void {
		if (this.statusTimer !== null) window.clearTimeout(this.statusTimer);
		this.statusTimer = null;
		for (const id of this.selfWriteTimers.values()) window.clearTimeout(id);
		for (const id of this.autoRefreshTimers.values()) window.clearTimeout(id);
		this.selfWriteTimers.clear();
		this.autoRefreshTimers.clear();
		this.selfWritingPaths.clear();
		this.inFlightPaths.clear();
		this.recordCache.clear();
		this.lastEditAt.clear();
		bindWhatPro(null);
		bindPro(null);
		this.pro = null;
	}

	isProActive(): boolean {
		return isPro();
	}

	needPro(featureLabel: string): boolean {
		if (isPro()) return true;
		proNotice(`${featureLabel} requires Pro.`);
		return false;
	}

	openWhatPro(): WhatProModal {
		return openWhatPro(this.app, this.pro, this.manifest.id, this.manifest.name);
	}

	async loadSettings(): Promise<void> {
		this.settings = normalizeSettings((await this.loadData()) as Partial<DataviewSnapshotBurnSettings> | null);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		const now = Date.now();
		for (const rule of this.settings.refreshRules) {
			if (rule.trigger === 'interval' && !this.lastIntervalRun.has(rule.id)) this.lastIntervalRun.set(rule.id, now);
		}
		this.scheduleStatusRefresh();
		this.settingTab?.update();
	}

	async setSetting(key: string, value: unknown): Promise<void> {
		const next: Record<string, unknown> = { ...this.settings, [key]: value };
		this.settings = normalizeSettings(next);
		await this.saveSettings();
	}

	private automationHost(): AutomationHost {
		return {
			app: this.app,
			settings: this.settings,
			inFlightPaths: this.inFlightPaths,
			createLazyEvaluator: () => this.createLazyEvaluator(),
			readActiveOrDisk: (f, cache) => this.readActiveOrDisk(f, cache),
			writeActiveOrDiskSafely: (f, before, after) => this.writeActiveOrDiskSafely(f, before, after),
			getCachedFrontmatterState: (f) => this.getCachedFrontmatterState(f),
			pushUndo: (label, files) => this.undoStack.push(label, files),
		};
	}

	private scheduleStatusRefresh(): void {
		if (this.statusTimer !== null) window.clearTimeout(this.statusTimer);
		this.statusTimer = window.setTimeout(() => {
			this.statusTimer = null;
			void this.updateStatusBar();
		}, STATUS_DEBOUNCE_MS);
	}

	private async updateStatusBar(): Promise<void> {
		if (!this.statusBarEl) return;
		const file = this.settings.showStatusBar ? this.app.workspace.getActiveFile() : null;
		if (!file || file.extension !== 'md') {
			this.statusBarEl.setText('');
			this.statusBarEl.addClass('dvb-hidden');
			return;
		}
		try {
			const counts = countNoteBlocks(await this.readActiveOrDisk(file, true));
			if (counts.liveCount === 0 && counts.snapshotCount === 0) {
				this.statusBarEl.setText('');
				this.statusBarEl.addClass('dvb-hidden');
				return;
			}
			this.statusBarEl.removeClass('dvb-hidden');
			this.statusBarEl.setText(`DV Burn: ${counts.liveCount} live, ${counts.snapshotCount} snap`);
		} catch {
			this.statusBarEl.setText('');
			this.statusBarEl.addClass('dvb-hidden');
		}
	}

	private getDataviewApi(): DataviewApiLike | null {
		if (!this.settings.preferDataviewApi) return null;
		const plugins = (this.app as unknown as { plugins?: { plugins?: Record<string, { api?: DataviewApiLike }> } }).plugins?.plugins;
		const dv = plugins?.dataview?.api;
		return dv && (typeof dv.queryMarkdown === 'function' || typeof dv.query === 'function') ? dv : null;
	}

	private getFileCacheSafe(file: TFile): ReturnType<typeof this.app.metadataCache.getFileCache> {
		try {
			return this.app.metadataCache?.getFileCache?.(file) ?? null;
		} catch {
			return null;
		}
	}

	private getCachedFrontmatterState(file: TFile): CachedFrontmatterState {
		const cache = this.getFileCacheSafe(file);
		if (!cache) return { hasCache: false, frontmatter: null };
		const fm = cache.frontmatter;
		return { hasCache: true, frontmatter: fm && typeof fm === 'object' ? fm : null };
	}

	private async loadVaultRecords(needTasks: boolean): Promise<VaultNoteRecord[]> {
		const records: VaultNoteRecord[] = [];
		for (const file of this.app.vault.getMarkdownFiles()) {
			try {
				const mtime = file.stat?.mtime ?? -1;
				const cached = this.recordCache.get(file.path);
				if (cached && mtime >= 0 && cached.mtime === mtime && (!needTasks || cached.hasTasks)) {
					records.push(cached.record);
					continue;
				}
				const cache = this.getFileCacheSafe(file);
				const content = await this.app.vault.cachedRead(file);
				const rec = buildVaultNoteRecord(file.path, content);
				if (cache?.frontmatter && typeof cache.frontmatter === 'object') {
					rec.frontmatter = { ...rec.frontmatter, ...cache.frontmatter };
					const fmTags = extractTagsFromContent(cache.frontmatter, '');
					if (fmTags.length > 0) {
						rec.tags = [...new Set([...rec.tags, ...fmTags])].sort();
					}
				}
				if (mtime >= 0) {
					this.recordCache.set(file.path, { mtime, hasTasks: true, record: rec });
				}
				records.push(rec);
			} catch {
				// Skip unreadable files.
			}
		}
		return records;
	}

	isIndexReadyForAutoRefresh(): boolean {
		let cacheResolved = this.metadataResolved;
		if (!cacheResolved) {
			try {
				cacheResolved = (this.app.metadataCache as unknown as { resolved?: boolean } | undefined)?.resolved === true;
			} catch {
				cacheResolved = false;
			}
		}
		if (!cacheResolved) return false;
		const dvApi = this.getDataviewApi();
		if (dvApi) {
			if (dvApi.index && typeof dvApi.index.initialized === 'boolean') return dvApi.index.initialized || this.dataviewReady;
			return this.dataviewReady;
		}
		return true;
	}

	private createLazyEvaluator(): (query: string, sourcePath: string) => Promise<DqlEvalResult> {
		let cachedMetaNotes: VaultNoteRecord[] | null = null;
		let cachedTaskNotes: VaultNoteRecord[] | null = null;
		const regionCache = new Map<string, SnapshotRegion[]>();

		const getRegionsForPath = async (path: string): Promise<SnapshotRegion[]> => {
			const cached = regionCache.get(path);
			if (cached) return cached;
			const f = this.app.vault.getAbstractFileByPath(path);
			if (!(f instanceof TFile)) {
				regionCache.set(path, []);
				return [];
			}
			try {
				const text = await this.app.vault.cachedRead(f);
				const regions = text.includes('dv-burn:start') ? scanSnapshotRegions(text.replace(/\r\n/g, '\n').split('\n')).regions : [];
				regionCache.set(path, regions);
				return regions;
			} catch {
				regionCache.set(path, []);
				return [];
			}
		};

		return async (query: string, sourcePath: string): Promise<DqlEvalResult> => {
			const isTask = isTaskDqlQuery(query);
			const dvApi = this.getDataviewApi();
			if (dvApi) {
				if (dvApi.index && dvApi.index.initialized === false && !this.dataviewReady) {
					return { ok: false, markdown: '', rowCount: 0, engine: 'dataview', error: 'Dataview is still indexing. Try again in a moment.' };
				}
				try {
					const scopedQuery = addSelfExclusionToDql(query, sourcePath);
					if (isTask && typeof dvApi.query === 'function') {
						const qRes = await dvApi.query(scopedQuery, sourcePath);
						if (!qRes.successful) {
							return { ok: false, markdown: '', rowCount: 0, engine: 'dataview', error: qRes.error ? `Dataview error: ${qRes.error}` : 'Dataview query failed.' };
						}
						const rawValues = Array.isArray(qRes.value?.values) ? qRes.value.values : [];
						for (const p of collectTaskPathsFromValues(rawValues)) await getRegionsForPath(p);
						const md = renderDataviewTaskValues(rawValues, (p, line) => {
							const regs = regionCache.get(p) ?? [];
							return regs.some((r) => line >= r.startLine && line <= r.endLine);
						});
						const rowCount = md === '_No matching tasks._' ? 0 : md.split('\n').length;
						return { ok: true, markdown: md, rowCount, engine: 'dataview' };
					}
					if (typeof dvApi.queryMarkdown === 'function') {
						const res = await dvApi.queryMarkdown(scopedQuery, sourcePath);
						if (res.successful && typeof res.value === 'string') {
							const trimmed = res.value.trim();
							return { ok: true, markdown: trimmed || '_No results._', rowCount: trimmed ? trimmed.split('\n').length : 0, engine: 'dataview' };
						}
						return { ok: false, markdown: '', rowCount: 0, engine: 'dataview', error: res.error ? `Dataview error: ${res.error}` : 'Dataview query failed.' };
					}
				} catch (err: unknown) {
					return { ok: false, markdown: '', rowCount: 0, engine: 'dataview', error: err instanceof Error ? `Dataview API error: ${err.message}` : 'Dataview API error.' };
				}
			}
			if (isTask) {
				cachedTaskNotes ??= await this.loadVaultRecords(true);
				return evaluateLocalDql(query, cachedTaskNotes, sourcePath);
			}
			cachedMetaNotes ??= await this.loadVaultRecords(false);
			return evaluateLocalDql(query, cachedMetaNotes, sourcePath);
		};
	}

	private async readActiveOrDisk(file: TFile, useCache = false): Promise<string> {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (view && view.file?.path === file.path && typeof view.editor?.getValue === 'function') {
			return view.editor.getValue();
		}
		return useCache ? this.app.vault.cachedRead(file) : this.app.vault.read(file);
	}

	private async writeActiveOrDiskSafely(file: TFile, expectedBefore: string, nextContent: string): Promise<boolean> {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const mark = () => {
			this.selfWritingPaths.add(file.path);
			const prev = this.selfWriteTimers.get(file.path);
			if (prev !== undefined) window.clearTimeout(prev);
		};
		const release = () => {
			const id = window.setTimeout(() => {
				this.selfWritingPaths.delete(file.path);
				this.selfWriteTimers.delete(file.path);
			}, 300);
			this.selfWriteTimers.set(file.path, id);
		};

		if (
			view &&
			view.file?.path === file.path &&
			typeof view.editor?.getValue === 'function' &&
			typeof view.editor?.replaceRange === 'function' &&
			typeof view.editor?.offsetToPos === 'function'
		) {
			if (view.editor.getValue() !== expectedBefore) return false;
			mark();
			try {
				let prefix = 0;
				const minLen = Math.min(expectedBefore.length, nextContent.length);
				while (prefix < minLen && expectedBefore.charCodeAt(prefix) === nextContent.charCodeAt(prefix)) prefix++;
				let suffix = 0;
				while (
					suffix < minLen - prefix &&
					expectedBefore.charCodeAt(expectedBefore.length - 1 - suffix) === nextContent.charCodeAt(nextContent.length - 1 - suffix)
				) {
					suffix++;
				}
				view.editor.replaceRange(
					nextContent.slice(prefix, nextContent.length - suffix),
					view.editor.offsetToPos(prefix),
					view.editor.offsetToPos(expectedBefore.length - suffix),
				);
				const saveFn = (view as unknown as { save?: () => Promise<void> }).save;
				if (typeof saveFn === 'function') await saveFn.call(view);
			} finally {
				release();
			}
			return true;
		}

		mark();
		try {
			if (typeof this.app.vault.process === 'function') {
				let applied = false;
				await this.app.vault.process(file, (disk) => {
					if (disk !== expectedBefore) return disk;
					applied = true;
					return nextContent;
				});
				return applied;
			}
			if ((await this.app.vault.read(file)) !== expectedBefore) return false;
			await this.app.vault.modify(file, nextContent);
			return true;
		} finally {
			release();
		}
	}

	async burnActiveNote(cursorOnly: boolean): Promise<void> {
		const file = this.app.workspace.getActiveFile();
		if (!file || file.extension !== 'md') {
			new Notice('Open a Markdown note first.');
			return;
		}
		if (this.inFlightPaths.has(file.path)) {
			new Notice('Snapshot update already in progress for this note.');
			return;
		}
		const cursorLine = cursorOnly ? this.app.workspace.getActiveViewOfType(MarkdownView)?.editor.getCursor().line : undefined;
		if (cursorOnly && cursorLine === undefined) {
			new Notice('Focus a Markdown editor and place the cursor inside a Dataview block.');
			return;
		}
		this.inFlightPaths.add(file.path);
		try {
			const before = await this.readActiveOrDisk(file);
			const summary = await burnMarkdownContent(before, file.path, this.createLazyEvaluator(), {
				placement: this.settings.placement,
				includeTimestamp: this.settings.includeTimestamp,
				nowIso: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
				cursorLine,
			});
			if (summary.errors.length > 0 && summary.burnedCount === 0) {
				new Notice(summary.errors[0] ?? 'Could not evaluate Dataview query.');
				return;
			}
			if (summary.burnedCount === 0) {
				new Notice(cursorOnly ? 'Place the cursor inside a Dataview block or snapshot.' : 'No Dataview blocks found in this note.');
				return;
			}
			const errNote = summary.errors.length > 0 ? ` (${summary.errors.length} error(s))` : '';
			if (!summary.changed) {
				new Notice(`Snapshots are already up to date${errNote}.`);
				return;
			}
			if (!(await this.writeActiveOrDiskSafely(file, before, summary.content))) {
				new Notice('Note changed while evaluating queries. Run the command again.');
				return;
			}
			this.undoStack.push(`Burn ${file.basename}`, [{ path: file.path, before, after: summary.content }]);
			this.scheduleStatusRefresh();
			new Notice(`Burned ${summary.burnedCount} snapshot(s) in ${file.basename}${errNote}.`);
		} finally {
			this.inFlightPaths.delete(file.path);
		}
	}

	private async handleStatusBarClick(): Promise<void> {
		const file = this.app.workspace.getActiveFile();
		if (!file || file.extension !== 'md') return;
		const counts = countNoteBlocks(await this.readActiveOrDisk(file, true));
		await (counts.snapshotCount === 0 && counts.liveCount > 0 ? this.burnActiveNote(false) : this.refreshActiveNote());
	}

	async refreshActiveNote(): Promise<void> {
		const file = this.app.workspace.getActiveFile();
		if (!file || file.extension !== 'md') {
			new Notice('Open a Markdown note first.');
			return;
		}
		if (this.inFlightPaths.has(file.path)) {
			new Notice('Snapshot update already in progress for this note.');
			return;
		}
		this.inFlightPaths.add(file.path);
		try {
			const before = await this.readActiveOrDisk(file);
			const summary = await refreshSnapshotsOnly(before, file.path, this.createLazyEvaluator(), {
				includeTimestamp: this.settings.includeTimestamp,
				nowIso: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
			});
			if (summary.errors.length > 0 && summary.burnedCount === 0) {
				new Notice(summary.errors[0] ?? 'Could not refresh Dataview snapshot.');
				return;
			}
			if (summary.burnedCount === 0) {
				new Notice('No burned snapshots found in this note. Run "Burn all queries in active note" first.');
				return;
			}
			const errNote = summary.errors.length > 0 ? ` (${summary.errors.length} error(s))` : '';
			if (!summary.changed) {
				new Notice(`All snapshots in this note are already up to date${errNote}.`);
				return;
			}
			if (!(await this.writeActiveOrDiskSafely(file, before, summary.content))) {
				new Notice('Note changed while refreshing snapshots. Run the command again.');
				return;
			}
			this.undoStack.push(`Refresh ${file.basename}`, [{ path: file.path, before, after: summary.content }]);
			this.scheduleStatusRefresh();
			new Notice(`Refreshed ${summary.burnedCount} snapshot(s) in ${file.basename}${errNote}.`);
		} finally {
			this.inFlightPaths.delete(file.path);
		}
	}

	async unfreezeActiveNote(): Promise<void> {
		const file = this.app.workspace.getActiveFile();
		if (!file || file.extension !== 'md') {
			new Notice('Open a Markdown note first.');
			return;
		}
		if (this.inFlightPaths.has(file.path)) {
			new Notice('Snapshot update already in progress for this note.');
			return;
		}
		this.inFlightPaths.add(file.path);
		try {
			const before = await this.readActiveOrDisk(file);
			const result = unfreezeMarkdownContent(before);
			if (result.restoredCount === 0) {
				new Notice('No frozen snapshots with embedded source queries found in this note.');
				return;
			}
			if (!(await this.writeActiveOrDiskSafely(file, before, result.content))) {
				new Notice('Note changed while unfreezing snapshots. Run the command again.');
				return;
			}
			this.undoStack.push(`Unfreeze ${file.basename}`, [{ path: file.path, before, after: result.content }]);
			this.scheduleStatusRefresh();
			new Notice(`Restored ${result.restoredCount} live Dataview block(s).`);
		} finally {
			this.inFlightPaths.delete(file.path);
		}
	}

	openBatchBurnModal(): void {
		if (!this.needPro('Vault-wide batch burn and refresh')) return;
		new BatchBurnModal(this.app, this).open();
	}

	async planBatchBurn(scopeType: 'folder' | 'tag', scopeValue: string, mode: 'burn-all' | 'refresh-only'): Promise<BatchNotePlan[]> {
		const { plans, errorCount } = await planVaultBatchBurn(this.automationHost(), scopeType, scopeValue, mode);
		if (errorCount > 0) new Notice(`Batch scan skipped ${errorCount} query error(s).`);
		return plans;
	}

	async applyBatchPlans(plans: BatchNotePlan[], label: string): Promise<number> {
		const { updated, skipped } = await applyVaultBatchPlans(this.automationHost(), plans, label);
		if (updated > 0) {
			this.scheduleStatusRefresh();
			const skipMsg = skipped > 0 ? ` (${skipped} modified note(s) skipped)` : '';
			new Notice(`Updated snapshots in ${updated} note(s)${skipMsg}.`);
		} else if (skipped > 0) {
			new Notice(`Skipped ${skipped} note(s) that changed before updates were applied.`);
		}
		return updated;
	}

	async openActiveDiffPreview(): Promise<void> {
		if (!this.needPro('Snapshot diff preview')) return;
		const file = this.app.workspace.getActiveFile();
		if (!file || file.extension !== 'md') {
			new Notice('Open a Markdown note first.');
			return;
		}
		const before = await this.readActiveOrDisk(file);
		const summary = await burnMarkdownContent(before, file.path, this.createLazyEvaluator(), {
			placement: this.settings.placement,
			includeTimestamp: this.settings.includeTimestamp,
			nowIso: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
		});
		if (summary.errors.length > 0 && summary.burnedCount === 0) {
			new Notice(summary.errors[0] ?? 'Could not evaluate Dataview query.');
			return;
		}
		if (!summary.changed) {
			const errNote = summary.errors.length > 0 ? ` (${summary.errors.length} error(s))` : '';
			new Notice(`No snapshot changes detected for this note${errNote}.`);
			return;
		}
		const plan: BatchNotePlan = { path: file.path, before, after: summary.content, burnedCount: summary.burnedCount, diff: computeLineDiff(before, summary.content) };
		new DiffPreviewModal(this.app, `Snapshot diff preview: ${file.basename}`, [plan], async () => {
			await this.applyBatchPlans([plan], `Previewed burn ${file.basename}`);
		}).open();
	}

	openRefreshRulesModal(): void {
		if (!this.needPro('Auto-refresh property rules')) return;
		new RefreshRulesModal(this.app, this).open();
	}

	async openExportCleanModal(): Promise<void> {
		if (!this.needPro('Clean Markdown export')) return;
		const file = this.app.workspace.getActiveFile();
		if (!file || file.extension !== 'md') {
			new Notice('Open a Markdown note first.');
			return;
		}
		const clean = exportCleanMarkdown(await this.readActiveOrDisk(file), this.settings.stripLiveQueriesOnExport);
		new ExportCleanModal(this.app, file.basename, clean, async (outText) => {
			const dir = normalizeFolderPath(file.parent?.path ?? '');
			const prefix = dir.length > 0 ? `${dir}/${file.basename}-clean` : `${file.basename}-clean`;
			let targetPath = `${prefix}.md`;
			let suffix = 2;
			while (this.app.vault.getAbstractFileByPath(targetPath) !== null) {
				targetPath = `${prefix}-${suffix}.md`;
				suffix++;
			}
			await this.app.vault.create(targetPath, outText);
			new Notice(`Saved clean Markdown to ${targetPath}.`);
		}).open();
	}

	async undoLastSnapshotUpdate(): Promise<void> {
		if (!this.needPro('Snapshot undo stack')) return;
		const entry = this.undoStack.pop();
		if (!entry) {
			new Notice('Nothing to undo.');
			return;
		}
		let restored = 0;
		let skipped = 0;
		for (const item of entry.files) {
			if (this.inFlightPaths.has(item.path)) {
				skipped++;
				continue;
			}
			const file = this.app.vault.getAbstractFileByPath(item.path);
			if (!(file instanceof TFile)) continue;
			this.inFlightPaths.add(item.path);
			try {
				if (await this.writeActiveOrDiskSafely(file, item.after, item.before)) restored++;
				else skipped++;
			} finally {
				this.inFlightPaths.delete(item.path);
			}
		}
		this.scheduleStatusRefresh();
		if (skipped > 0 && restored === 0) {
			this.undoStack.push(entry.label, entry.files);
			new Notice(`Skipped undo for "${entry.label}" because ${skipped} note(s) changed after the snapshot update.`);
		} else if (skipped > 0) {
			new Notice(`Reverted ${restored} note(s) from "${entry.label}"; skipped ${skipped} modified note(s).`);
		} else {
			new Notice(`Reverted "${entry.label}" (${restored} note(s) restored).`);
		}
	}

	private scheduleAutoRefreshOnSave(file: TFile): void {
		if (!isPro()) return;
		const existing = this.autoRefreshTimers.get(file.path);
		if (existing !== undefined) window.clearTimeout(existing);
		const timerId = window.setTimeout(() => {
			this.autoRefreshTimers.delete(file.path);
			void this.maybeAutoRefreshOnSave(file);
		}, AUTO_REFRESH_DEBOUNCE_MS);
		this.autoRefreshTimers.set(file.path, timerId);
	}

	async maybeAutoRefreshOnSave(file: TFile): Promise<boolean> {
		if (!isPro() || !this.isIndexReadyForAutoRefresh()) return false;
		return runAutoRefreshOnSave(this.automationHost(), file);
	}

	async runIntervalRules(nowMs = Date.now()): Promise<number> {
		if (!isPro() || !this.isIndexReadyForAutoRefresh() || this.intervalRunning) return 0;
		this.intervalRunning = true;
		try {
			return await runScheduledIntervalRules(this.automationHost(), this.lastIntervalRun, nowMs, this.lastEditAt);
		} finally {
			this.intervalRunning = false;
		}
	}
}

export const NOTEMODS_TIER2_META = { cutoff: '2026-12-04T00:00:00Z', oneTimeTier: 690565, monthlyTier: 690564, oneTimeUsd: 29, monthlyUsd: 9 };
