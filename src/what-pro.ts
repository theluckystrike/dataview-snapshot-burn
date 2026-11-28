// "What Pro adds" for this plugin: each Pro feature runs the real snapshot, diff, rule matching, or clean export code
// on sample in-memory data. Demos never read or write vault files and never turn Pro on.
import type { App } from 'obsidian';
import type { SponsorsManager } from './license/index';
import { demoText, showWhatProAdds, type WhatProDemoFeature, type WhatProModal } from './license/github-obsidian';
import { buildVaultNoteRecord } from './dql';
import { PRO_UI, SPONSORS } from './pro';
import { PRO_FEATURES } from './pro-features';
import { burnNoteWithLocalEvaluator, computeLineDiff, exportCleanMarkdown, matchesPropertyRule } from './snapshot';
import type { PropertyRefreshRule } from './types';

export const SAMPLE_BURN_DATA = {
	vaultNotes: [
		buildVaultNoteRecord(
			'Projects/Alpha.md',
			'---\nstatus: active\npriority: 1\ntags: [project]\n---\n- [ ] Ship v1 release\n- [x] Draft spec\n',
		),
		buildVaultNoteRecord(
			'Projects/Beta.md',
			'---\nstatus: draft\npriority: 2\ntags: [project]\n---\n- [ ] Write migration guide\n',
		),
	],
	dashboardNote: {
		path: 'Projects/Overview.md',
		content: [
			'---',
			'dv-auto-burn: true',
			'---',
			'# Project overview',
			'',
			'```dataview',
			'TABLE status, priority FROM "Projects" SORT priority ASC',
			'```',
		].join('\n'),
	},
	staleNote: {
		path: 'Projects/Stale.md',
		content: [
			'```dataview',
			'TABLE status, priority FROM "Projects" SORT priority ASC',
			'```',
			'<!-- dv-burn:start id="q1-demo" updated="2026-11-01T00:00:00Z" -->',
			'| File | status | priority |',
			'| --- | --- | --- |',
			'| [[Alpha]] | draft | 3 |',
			'<!-- dv-burn:end -->',
		].join('\n'),
	},
	rule: {
		id: 'demo-rule',
		property: 'dv-auto-burn',
		value: 'true',
		trigger: 'on-save' as const,
		intervalMinutes: 15,
		enabled: true,
	} as PropertyRefreshRule,
};

const DEMOS: Record<string, (el: HTMLElement) => void> = {
	batch: (el) => {
		const res = burnNoteWithLocalEvaluator(
			SAMPLE_BURN_DATA.dashboardNote.path,
			SAMPLE_BURN_DATA.dashboardNote.content,
			SAMPLE_BURN_DATA.vaultNotes,
			{ placement: 'below', includeTimestamp: true, nowIso: '2026-11-26T12:00:00Z' },
		);
		demoText(
			el,
			`Batch burn output for ${SAMPLE_BURN_DATA.dashboardNote.path} (${res.burnedCount} snapshot updated):`,
			res.content,
		);
	},
	diff: (el) => {
		const updated = burnNoteWithLocalEvaluator(
			SAMPLE_BURN_DATA.staleNote.path,
			SAMPLE_BURN_DATA.staleNote.content,
			SAMPLE_BURN_DATA.vaultNotes,
			{ placement: 'below', includeTimestamp: true, nowIso: '2026-11-26T12:00:00Z' },
		);
		const diff = computeLineDiff(SAMPLE_BURN_DATA.staleNote.content, updated.content);
		const lines = diff.lines
			.filter((l) => l.kind !== 'context')
			.map((l) => `${l.kind === 'added' ? '+' : '-'} ${l.text}`);
		demoText(
			el,
			`Diff preview (+${diff.added} / -${diff.removed} lines) before overwriting ${SAMPLE_BURN_DATA.staleNote.path}:`,
			lines.join('\n'),
		);
	},
	rules: (el) => {
		const matched = matchesPropertyRule(SAMPLE_BURN_DATA.dashboardNote.content, SAMPLE_BURN_DATA.rule);
		const summary = [
			`Rule: property "${SAMPLE_BURN_DATA.rule.property}" = "${SAMPLE_BURN_DATA.rule.value}" (${SAMPLE_BURN_DATA.rule.trigger})`,
			`Note: ${SAMPLE_BURN_DATA.dashboardNote.path}`,
			`Matched: ${matched ? 'yes (auto-refresh armed)' : 'no'}`,
		];
		demoText(el, 'Property-driven auto-refresh evaluation:', summary.join('\n'));
	},
	export: (el) => {
		const burned = burnNoteWithLocalEvaluator(
			SAMPLE_BURN_DATA.dashboardNote.path,
			SAMPLE_BURN_DATA.dashboardNote.content,
			SAMPLE_BURN_DATA.vaultNotes,
			{ placement: 'below', includeTimestamp: true, nowIso: '2026-11-26T12:00:00Z' },
		);
		const clean = exportCleanMarkdown(burned.content, true);
		demoText(el, 'Clean Markdown export with comment markers and live fences removed:', clean);
	},
};

export function whatProFeatures(): WhatProDemoFeature[] {
	return PRO_FEATURES.map((f) => ({
		...f,
		demo:
			DEMOS[f.id] ??
			((el: HTMLElement) => {
				el.createEl('p', { text: f.line });
			}),
	}));
}

export function openWhatPro(
	app: App,
	pro: SponsorsManager | null,
	pluginId: string,
	pluginName: string,
): WhatProModal {
	return showWhatProAdds(
		app,
		pro,
		{ pluginId, pluginName, features: whatProFeatures(), priceText: PRO_UI.priceText },
		SPONSORS,
	);
}
