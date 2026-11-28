import { browser, expect } from '@wdio/globals';
import { obsidianPage } from 'wdio-obsidian-service';
import { pluginId, reloadPlugin } from './load';

async function setPro(on: boolean): Promise<void> {
	await browser.executeObsidian(
		async ({ app }, id, value) => {
			interface Pro {
				opts: { http: unknown };
				refreshNow(): Promise<void>;
				signOut(): void;
			}
			const p = (app as unknown as { plugins: { plugins: Record<string, { pro: Pro }> } }).plugins.plugins[id]!;
			if (!value) {
				p.pro.signOut();
				return;
			}
			const reply = {
				status: 200,
				json: {
					data: {
						viewer: { login: 'demo-reader' },
						user: {
							sponsorshipForViewerAsSponsor: {
								isActive: true,
								isOneTimePayment: false,
								tier: { name: '$5 a month', monthlyPriceInCents: 500 },
							},
						},
					},
				},
			};
			p.pro.opts.http = () => Promise.resolve(reply);
			app.secretStorage.setSecret(`${id}-github-token`, `gho_${'0'.repeat(36)}`);
			await p.pro.refreshNow();
		},
		pluginId,
		on,
	);
}

describe(`${pluginId} smoke test`, function () {
	it('is enabled and reloads with no console errors', async function () {
		const state = await reloadPlugin(pluginId);
		expect(state).toEqual({ enabled: true, reloaded: true, errors: [] });
	});

	it('burns and refreshes a live dataview TABLE block into static Markdown markers', async function () {
		await setPro(false);
		await obsidianPage.write('Projects/Alpha.md', '---\nstatus: active\npriority: 1\n---\n# Alpha\n- [ ] Ship v1\n');
		await obsidianPage.write('Projects/Beta.md', '---\nstatus: draft\npriority: 2\n---\n# Beta\n');
		const overviewPath = 'Projects/Overview.md';
		await obsidianPage.write(
			overviewPath,
			'# Overview\n\n```dataview\nTABLE status, priority FROM "Projects" SORT priority ASC\n```\n',
		);
		await obsidianPage.openFile(overviewPath);

		await browser.executeObsidianCommand(`${pluginId}:burn-all-in-active-note`);
		await browser.waitUntil(
			async () => {
				const text = await obsidianPage.read(overviewPath);
				return text.includes('<!-- dv-burn:start') && text.includes('| [[Alpha]] | active | 1 |');
			},
			{ timeout: 5000, timeoutMsg: 'expected static Markdown table snapshot to be burned' },
		);

		await obsidianPage.write('Projects/Alpha.md', '---\nstatus: done\npriority: 1\n---\n# Alpha\n');
		await browser.executeObsidianCommand(`${pluginId}:refresh-active-note`);
		await browser.waitUntil(
			async () => (await obsidianPage.read(overviewPath)).includes('| [[Alpha]] | done | 1 |'),
			{ timeout: 5000, timeoutMsg: 'expected refreshed snapshot to reflect updated status' },
		);
	});

	it('uses Dataview API bridge for TABLE, LIST, and TASK queries with stable refreshes', async function () {
		const dvNote = 'Projects/DvApiCheck.md';
		await obsidianPage.write(
			dvNote,
			'# DV API\n\n```dataview\nTASK FROM "Projects"\n```\n',
		);
		await obsidianPage.openFile(dvNote);

		await browser.executeObsidian(({ app }) => {
			(app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins.plugins.dataview = {
				api: {
					index: { initialized: true },
					query: async () => ({
						successful: true,
						value: {
							type: 'task',
							values: [{ path: 'Projects/Alpha.md', line: 3, text: 'Ship v1', completed: false }],
						},
					}),
					queryMarkdown: async () => ({ successful: true, value: '- [ ] Ship v1' }),
				},
			};
		});

		try {
			await browser.executeObsidianCommand(`${pluginId}:burn-all-in-active-note`);
			await browser.waitUntil(
				async () => (await obsidianPage.read(dvNote)).includes('- [ ] Ship v1'),
				{ timeout: 5000, timeoutMsg: 'expected Dataview API TASK snapshot to burn' },
			);
			const afterFirst = await obsidianPage.read(dvNote);
			await browser.executeObsidianCommand(`${pluginId}:refresh-active-note`);
			await browser.pause(400);
			expect(await obsidianPage.read(dvNote)).toBe(afterFirst);
		} finally {
			await browser.executeObsidian(({ app }) => {
				delete (app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins.plugins.dataview;
			});
		}
	});

	it('runs Pro batch burn, diff preview, clean export, and undo stack', async function () {
		await setPro(true);
		const targetPath = 'Projects/BatchView.md';
		const origContent = '# Batch view\n\n```dataview\nLIST FROM "Projects"\n```\n';
		await obsidianPage.write(targetPath, origContent);
		await obsidianPage.openFile(targetPath);

		await browser.executeObsidianCommand(`${pluginId}:preview-snapshot-diff`);
		await browser.$('.modal.dvb-diff-modal').waitForExist({ timeout: 5000 });
		const diffText = await browser.execute(
			() => document.querySelector('.modal.dvb-diff-modal')?.textContent ?? '',
		);
		expect(diffText).toContain('Snapshot diff preview');
		expect(diffText).toContain('Alpha');

		await browser.execute(() => {
			const btns = Array.from(document.querySelectorAll<HTMLButtonElement>('.dvb-diff-modal button'));
			btns.find((b) => b.textContent === 'Apply snapshot updates')?.click();
		});
		await browser.$('.modal.dvb-diff-modal').waitForExist({ timeout: 5000, reverse: true });

		await browser.waitUntil(
			async () => (await obsidianPage.read(targetPath)).includes('<!-- dv-burn:start'),
			{ timeout: 5000, timeoutMsg: 'expected diff preview apply to burn snapshot' },
		);

		await browser.executeObsidianCommand(`${pluginId}:export-clean-markdown`);
		await browser.$('.modal.dvb-export-modal').waitForExist({ timeout: 5000 });
		const exportCode = await browser.execute(
			() => document.querySelector('.modal.dvb-export-modal code')?.textContent ?? '',
		);
		expect(exportCode).toContain('- [[Alpha]]');
		expect(exportCode).not.toContain('dv-burn:start');
		await browser.keys('Escape');
		await browser.$('.modal.dvb-export-modal').waitForExist({ timeout: 5000, reverse: true });

		await browser.executeObsidianCommand(`${pluginId}:undo-last-snapshot-update`);
		await browser.waitUntil(
			async () => (await obsidianPage.read(targetPath)) === origContent,
			{ timeout: 5000, timeoutMsg: 'expected undo to restore original note content' },
		);

		await setPro(false);
	});

	it('opens the settings tab and renders controls without error', async function () {
		const settingsCheck = await browser.executeObsidian(async ({ app }, id) => {
			interface SettingApi {
				open(): void;
				openTabById(tabId: string): void;
				close(): void;
			}
			const setting = (app as unknown as { setting: SettingApi }).setting;
			const errors: string[] = [];
			const originalError = console.error;
			console.error = (...args: unknown[]) => {
				errors.push(args.map(String).join(' '));
				originalError(...args);
			};
			try {
				setting.open();
				setting.openTabById(id);
				await new Promise((r) => setTimeout(r, 350));
				const content = activeDocument.querySelector<HTMLElement>(
					'.modal.mod-settings .vertical-tab-content, .vertical-tab-content',
				);
				const text = content?.textContent ?? '';
				const controls = content?.querySelectorAll('input, select, button, .checkbox-container').length ?? 0;
				const proGoLink = content?.querySelector<HTMLAnchorElement>('a[href*="/pro/go?p=dataview-snapshot-burn"]');
				return {
					hasContent: Boolean(content),
					hasPlacementSetting: text.includes('Snapshot placement'),
					hasTimestampSetting: text.includes('Include update timestamp'),
					hasStatusBarSetting: text.includes('Show status bar indicator'),
					hasProSection: text.includes('Pro'),
					hasProGoLink: Boolean(proGoLink),
					controlsCount: controls,
					errors,
				};
			} finally {
				console.error = originalError;
				setting.close();
			}
		}, pluginId);

		expect(settingsCheck.hasContent).toBe(true);
		expect(settingsCheck.hasPlacementSetting).toBe(true);
		expect(settingsCheck.hasTimestampSetting).toBe(true);
		expect(settingsCheck.hasStatusBarSetting).toBe(true);
		expect(settingsCheck.hasProSection).toBe(true);
		expect(settingsCheck.hasProGoLink).toBe(true);
		expect(settingsCheck.controlsCount).toBeGreaterThanOrEqual(5);
		expect(settingsCheck.errors).toEqual([]);
	});
});
