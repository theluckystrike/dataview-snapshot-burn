import { afterEach, describe, expect, it, vi } from 'vitest';
import { App, Modal, Notice, TFile } from 'obsidian-test-mocks/obsidian';
import DataviewSnapshotBurnPlugin from '../src/main';
import { bindPro, proGoUrl } from '../src/pro';
import { DEFAULT_SETTINGS, DataviewSnapshotBurnSettingTab, normalizeSettings } from '../src/settings';
import manifest from '../manifest.json';
import whatsNew from '../src/whats-new.json';

const plugins: DataviewSnapshotBurnPlugin[] = [];
afterEach(() => {
	for (const p of plugins.splice(0)) p.onunload();
	document.body.empty();
	vi.restoreAllMocks();
});

const proStub = (on: boolean) =>
	({
		isPro: () => on,
		getState: () => ({ status: on ? 'pro' : 'signed-out', lastAttemptAt: 0 }),
		hasToken: () => on,
		isChecking: () => false,
		config: {
			sponsorLogin: 'theluckystrike',
			oneTimeUsd: 15,
			minMonthlyUsd: 5,
			oneTimeMonths: 0,
			clientId: 'Ov23lic5UPGPZqhBlBGg',
			scope: 'read:user',
		},
		onChange: () => () => undefined,
		refresh: async () => undefined,
		refreshNow: async () => undefined,
		init: () => undefined,
		dispose: () => undefined,
		signOut: () => undefined,
	}) as never;

async function setup(files: Record<string, string> = {}, pro = false) {
	const app = App.createConfigured__({ files });
	const plugin = new DataviewSnapshotBurnPlugin(app as never, manifest as never);
	plugins.push(plugin);
	const saved: Record<string, unknown> = {};
	plugin.loadData = vi.fn(async () => saved.data ?? null);
	plugin.saveData = vi.fn(async (data: unknown) => {
		saved.data = data;
	});
	await plugin.onload();
	plugin.pro = proStub(pro);
	bindPro(plugin.pro);
	const notices: string[] = [];
	vi.spyOn(Notice.prototype, 'constructor__').mockImplementation((m: DocumentFragment | string) => {
		notices.push(String(typeof m === 'string' ? m : m.textContent));
	});
	return { app, plugin, notices };
}

describe('settings, metadata, and Pro URL routing', () => {
	it('normalizes settings and clamps refresh rule intervals', () => {
		const norm = normalizeSettings({
			placement: 'replace',
			includeTimestamp: false,
			refreshRules: [
				{ id: 'r1', property: 'publish', value: 'true', trigger: 'interval', intervalMinutes: 0, enabled: true },
				{ id: 'r2', property: '', value: 'true', trigger: 'on-save', intervalMinutes: 10, enabled: true },
			],
		});
		expect(norm.placement).toBe('replace');
		expect(norm.includeTimestamp).toBe(false);
		expect(norm.refreshRules).toHaveLength(1);
		expect(norm.refreshRules[0]?.intervalMinutes).toBe(1);
		expect(DEFAULT_SETTINGS.placement).toBe('below');
		expect(whatsNew.version).toBe(manifest.version);
	});

	it('builds contextual /pro/go URLs for each surface', () => {
		expect(proGoUrl('settings')).toBe('https://notemods.com/pro/go?p=dataview-snapshot-burn&s=settings');
		expect(proGoUrl('notice')).toBe('https://notemods.com/pro/go?p=dataview-snapshot-burn&s=notice');
	});

	it('exposes declarative settings definitions including upgrade card for free users', async () => {
		const { app, plugin } = await setup({}, false);
		const tab = new DataviewSnapshotBurnSettingTab(app as never, plugin);
		const defs = tab.getSettingDefinitions();
		const names = defs.map((d) => ('name' in d ? d.name : d.heading));
		expect(names).toContain('Snapshot placement');
		expect(names).toContain('Upgrade to Pro');
	});
});

describe('plugin free and Pro workflows', () => {
	it('burns and refreshes active note using local evaluator when Dataview is absent', async () => {
		const { app, plugin, notices } = await setup({
			'Projects/Alpha.md': '---\nstatus: active\npriority: 1\n---\n# Alpha\n',
			'Projects/Overview.md': '# Overview\n\n```dataview\nTABLE status FROM "Projects"\n```\n',
		});
		const file = app.vault.getAbstractFileByPath('Projects/Overview.md') as unknown as TFile;
		vi.spyOn(app.workspace, 'getActiveFile').mockReturnValue(file as never);

		await plugin.burnActiveNote(false);
		const burned = await app.vault.read(file as never);
		expect(burned).toContain('<!-- dv-burn:start');
		expect(burned).toContain('| [[Alpha]] | active |');
		expect(burned).toContain('<!-- dv-burn:end -->');
		expect(notices.some((n) => n.includes('Burned 1 snapshot'))).toBe(true);

		await app.vault.modify(
			app.vault.getAbstractFileByPath('Projects/Alpha.md') as never,
			'---\nstatus: done\npriority: 1\n---\n# Alpha\n',
		);
		await plugin.refreshActiveNote();
		const refreshed = await app.vault.read(file as never);
		expect(refreshed).toContain('| [[Alpha]] | done |');
	});

	it('blocks Pro commands for free users with a Pro notice', async () => {
		const { plugin, notices } = await setup({}, false);
		plugin.openBatchBurnModal();
		await plugin.openActiveDiffPreview();
		plugin.openRefreshRulesModal();
		await plugin.openExportCleanModal();
		await plugin.undoLastSnapshotUpdate();
		expect(notices.filter((n) => n.includes('requires Pro'))).toHaveLength(5);
	});

	it('runs Pro batch burn, undo stack, and clean export modal', async () => {
		const openedModals: Modal[] = [];
		vi.spyOn(Modal.prototype, 'constructor__').mockImplementation(function (this: Modal) {
			openedModals.push(this);
		});

		const { app, plugin } = await setup(
			{
				'Projects/Alpha.md': '---\nstatus: active\n---\n# Alpha\n',
				'Projects/Overview.md': '# Overview\n\n```dataview\nLIST FROM "Projects"\n```\n',
			},
			true,
		);

		const plans = await plugin.planBatchBurn('folder', 'Projects', 'burn-all');
		expect(plans).toHaveLength(1);
		const applied = await plugin.applyBatchPlans(plans, 'Test batch');
		expect(applied).toBe(1);

		const file = app.vault.getAbstractFileByPath('Projects/Overview.md') as unknown as TFile;
		expect(await app.vault.read(file as never)).toContain('- [[Alpha]]');

		vi.spyOn(app.workspace, 'getActiveFile').mockReturnValue(file as never);
		await plugin.openExportCleanModal();
		const exportModal = openedModals[openedModals.length - 1];
		expect(exportModal?.contentEl.textContent).toContain('Comment markers removed');
		expect(exportModal?.contentEl.textContent).not.toContain('dv-burn:start');

		await plugin.undoLastSnapshotUpdate();
		expect(await app.vault.read(file as never)).not.toContain('dv-burn:start');
	});

	it('refuses cursor-only burn without a focused MarkdownView and skips undo on manually edited files', async () => {
		const { app, plugin, notices } = await setup(
			{
				'Projects/Alpha.md': '---\nstatus: active\n---\n# Alpha\n',
				'Projects/Overview.md': '# Overview\n\n```dataview\nLIST FROM "Projects"\n```\n',
			},
			true,
		);
		const file = app.vault.getAbstractFileByPath('Projects/Overview.md') as unknown as TFile;
		vi.spyOn(app.workspace, 'getActiveFile').mockReturnValue(file as never);
		vi.spyOn(app.workspace, 'getActiveViewOfType').mockReturnValue(null);

		await plugin.burnActiveNote(true);
		expect(notices.some((n) => n.includes('Focus a Markdown editor'))).toBe(true);
		expect(await app.vault.read(file as never)).not.toContain('dv-burn:start');

		await plugin.burnActiveNote(false);
		const burned = await app.vault.read(file as never);
		expect(burned).toContain('dv-burn:start');

		await app.vault.modify(file as never, `${burned}\nManual user edit.\n`);
		await plugin.undoLastSnapshotUpdate();
		expect(await app.vault.read(file as never)).toContain('Manual user edit.');
		expect(notices.some((n) => n.includes('Skipped undo'))).toBe(true);
		// Undo entry is preserved for retry when all files are skipped
		expect(plugin.undoStack.size()).toBe(1);
		await app.vault.modify(file as never, burned);
		await plugin.undoLastSnapshotUpdate();
		expect(await app.vault.read(file as never)).not.toContain('dv-burn:start');
		expect(plugin.undoStack.size()).toBe(0);
	});

	it('patches only the changed range in MarkdownView editor and blocks burn when Dataview is still indexing', async () => {
		const { app, plugin, notices } = await setup(
			{
				'Projects/Alpha.md': '---\nstatus: active\n---\n# Alpha\n',
				'Projects/Overview.md': '# Title\n\n```dataview\nLIST FROM "Projects"\n```\n\nFooter text\n',
			},
			true,
		);
		const file = app.vault.getAbstractFileByPath('Projects/Overview.md') as unknown as TFile;
		vi.spyOn(app.workspace, 'getActiveFile').mockReturnValue(file as never);

		// 1. Dataview present but still indexing -> refuses to overwrite snapshot
		(app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins = {
			plugins: {
				dataview: {
					api: {
						index: { initialized: false },
						queryMarkdown: vi.fn(async () => ({ successful: true, value: '' })),
					},
				},
			},
		};
		await plugin.burnActiveNote(false);
		expect(notices.some((n) => n.includes('Dataview is still indexing'))).toBe(true);
		expect(await app.vault.read(file as never)).not.toContain('dv-burn:start');

		// 2. Remove Dataview mock and verify minimal replaceRange preserves untouched prefix/suffix
		(app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins = { plugins: {} };
		let docText = await app.vault.read(file as never);
		const replaceCalls: Array<{ text: string; from: { line: number; ch: number }; to: { line: number; ch: number } }> = [];
		const offsetToPos = (offset: number): { line: number; ch: number } => {
			const head = docText.slice(0, offset);
			const lines = head.split('\n');
			return { line: lines.length - 1, ch: (lines[lines.length - 1] ?? '').length };
		};
		const fakeView = {
			file,
			editor: {
				getValue: () => docText,
				getCursor: () => ({ line: 0, ch: 0 }),
				offsetToPos,
				replaceRange: (text: string, from: { line: number; ch: number }, to: { line: number; ch: number }) => {
					replaceCalls.push({ text, from, to });
					const lines = docText.split('\n');
					const toOffset = (pos: { line: number; ch: number }) =>
						lines.slice(0, pos.line).reduce((acc, l) => acc + l.length + 1, 0) + pos.ch;
					docText = docText.slice(0, toOffset(from)) + text + docText.slice(toOffset(to));
				},
			},
			save: async () => {
				await app.vault.modify(file as never, docText);
			},
		};
		vi.spyOn(app.workspace, 'getActiveViewOfType').mockReturnValue(fakeView as never);

		await plugin.burnActiveNote(false);
		expect(replaceCalls).toHaveLength(1);
		// Prefix "# Title\n\n```dataview\nLIST FROM \"Projects\"\n```" is untouched (from.line >= 4)
		expect(replaceCalls[0]?.from.line).toBeGreaterThanOrEqual(4);
		expect(docText).toContain('# Title');
		expect(docText).toContain('- [[Alpha]]');
		expect(docText).toContain('Footer text');
	});

	it('keeps Dataview TASK snapshots stable across repeated refreshes while filtering burned copies by line', async () => {
		const { app, plugin } = await setup(
			{
				'Projects/Alpha.md': '# Alpha\n- [ ] Real task\n',
				'Projects/Other.md': '# Other\n<!-- dv-burn:start id="x" -->\n- [ ] Real task\n<!-- dv-burn:end -->\n',
				'Projects/Tasks.md': '# Tasks\n\n```dataview\nTASK FROM "Projects"\n```\n',
			},
			false,
		);
		const tasksFile = app.vault.getAbstractFileByPath('Projects/Tasks.md') as unknown as TFile;
		vi.spyOn(app.workspace, 'getActiveFile').mockReturnValue(tasksFile as never);

		(app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins = {
			plugins: {
				dataview: {
					api: {
						index: { initialized: true },
						query: vi.fn(async () => ({
							successful: true,
							value: {
								type: 'task',
								values: [
									{ path: 'Projects/Alpha.md', line: 1, text: 'Real task', completed: false },
									{ path: 'Projects/Other.md', line: 2, text: 'Real task', completed: false },
								],
							},
						})),
					},
				},
			},
		};

		await plugin.burnActiveNote(false);
		const first = await app.vault.read(tasksFile as never);
		expect(first).toContain('- [ ] Real task');
		expect(first.match(/- \[ \] Real task/g)).toHaveLength(1);

		await plugin.refreshActiveNote();
		const second = await app.vault.read(tasksFile as never);
		expect(second).toBe(first);
	});

	it('refuses to overwrite the active editor if user types during async query evaluation', async () => {
		const { app, plugin, notices } = await setup(
			{
				'Projects/Overview.md': '# Draft\n\n```dataview\nLIST FROM "Projects"\n```\n',
			},
			false,
		);
		const file = app.vault.getAbstractFileByPath('Projects/Overview.md') as unknown as TFile;
		vi.spyOn(app.workspace, 'getActiveFile').mockReturnValue(file as never);

		let editorBuf = '# Draft\n\n```dataview\nLIST FROM "Projects"\n```\n';
		const replaceSpy = vi.fn();
		vi.spyOn(app.workspace, 'getActiveViewOfType').mockReturnValue({
			file,
			editor: {
				getValue: () => editorBuf,
				getCursor: () => ({ line: 0, ch: 0 }),
				offsetToPos: () => ({ line: 0, ch: 0 }),
				replaceRange: replaceSpy,
			},
		} as never);

		(app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins = {
			plugins: {
				dataview: {
					api: {
						index: { initialized: true },
						queryMarkdown: vi.fn(async () => {
							// Simulate user typing while Dataview evaluates the query
							editorBuf += '\nUnsaved user typing';
							return { successful: true, value: '- [[Alpha]]' };
						}),
					},
				},
			},
		};

		await plugin.burnActiveNote(false);
		expect(replaceSpy).not.toHaveBeenCalled();
		expect(editorBuf).toContain('Unsaved user typing');
		expect(notices.some((n) => n.includes('Note changed while evaluating'))).toBe(true);
	});

	it('runs Pro on-save and interval auto-refresh rules safely', async () => {
		const { app, plugin } = await setup(
			{
				'Projects/Alpha.md': '---\nstatus: active\n---\n# Alpha\n',
				'Projects/Auto.md': [
					'---',
					'dv-auto-burn: true',
					'---',
					'```dataview',
					'TABLE status FROM "Projects"',
					'```',
					'<!-- dv-burn:start id="q1" updated="2026-10-01T00:00:00Z" -->',
					'| File | status |',
					'| --- | --- |',
					'| [[Alpha]] | old |',
					'<!-- dv-burn:end -->',
				].join('\n'),
			},
			true,
		);
		const autoFile = app.vault.getAbstractFileByPath('Projects/Auto.md') as unknown as TFile;
		// Blocked until metadataCache.resolved is true
		expect(await plugin.maybeAutoRefreshOnSave(autoFile)).toBe(false);
		(app.metadataCache as unknown as { resolved: boolean }).resolved = true;
		const refreshed = await plugin.maybeAutoRefreshOnSave(autoFile);
		expect(refreshed).toBe(true);
		expect(await app.vault.read(autoFile as never)).toContain('| [[Alpha]] | active |');

		// Interval rule waits for its interval and refreshes when due.
		plugin.settings.refreshRules = [
			{ id: 'int-1', property: 'dv-auto-burn', value: 'true', trigger: 'interval', intervalMinutes: 5, enabled: true },
		];
		await plugin.saveSettings();
		await app.vault.modify(
			app.vault.getAbstractFileByPath('Projects/Alpha.md') as never,
			'---\nstatus: done\n---\n# Alpha\n',
		);
		const tooEarly = await plugin.runIntervalRules(Date.now() + 60_000);
		expect(tooEarly).toBe(0);
		const dueNow = await plugin.runIntervalRules(Date.now() + 6 * 60_000);
		expect(dueNow).toBe(1);
		expect(await app.vault.read(autoFile as never)).toContain('| [[Alpha]] | done |');
	});
});
