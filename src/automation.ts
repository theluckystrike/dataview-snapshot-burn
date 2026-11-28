import { TFile, type App } from 'obsidian';
import { buildVaultNoteRecord, normalizeFolderPath, normalizeTagName } from './dql';
import {
	burnMarkdownContent,
	computeLineDiff,
	countNoteBlocks,
	matchesFrontmatterRule,
	matchesPropertyRule,
	refreshSnapshotsOnly,
} from './snapshot';
import type {
	BatchNotePlan,
	DataviewSnapshotBurnSettings,
	QueryEvaluator,
	UndoFileSnapshot,
} from './types';

export interface CachedFrontmatterState {
	hasCache: boolean;
	frontmatter: Record<string, unknown> | null;
}

export interface AutomationHost {
	app: App;
	settings: DataviewSnapshotBurnSettings;
	inFlightPaths: Set<string>;
	createLazyEvaluator: () => QueryEvaluator;
	readActiveOrDisk: (file: TFile, useCache?: boolean) => Promise<string>;
	writeActiveOrDiskSafely: (file: TFile, expectedBefore: string, nextContent: string) => Promise<boolean>;
	getCachedFrontmatterState: (file: TFile) => CachedFrontmatterState;
	pushUndo: (label: string, files: UndoFileSnapshot[]) => void;
}

export async function planVaultBatchBurn(
	host: AutomationHost,
	scopeType: 'folder' | 'tag',
	scopeValue: string,
	mode: 'burn-all' | 'refresh-only',
): Promise<{ plans: BatchNotePlan[]; errorCount: number }> {
	const evaluator = host.createLazyEvaluator();
	const cleanFolder = normalizeFolderPath(scopeValue).toLowerCase();
	const cleanTag = normalizeTagName(scopeValue);
	const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
	const plans: BatchNotePlan[] = [];
	let errorCount = 0;

	for (const file of host.app.vault.getMarkdownFiles()) {
		if (scopeValue.trim().length > 0 && scopeType === 'folder') {
			const folder = normalizeFolderPath(file.parent?.path ?? '').toLowerCase();
			if (folder !== cleanFolder && !folder.startsWith(`${cleanFolder}/`)) continue;
		}
		const before = await host.readActiveOrDisk(file, true);
		if (scopeValue.trim().length > 0 && scopeType === 'tag') {
			const record = buildVaultNoteRecord(file.path, before);
			if (!record.tags.some((t) => t === cleanTag || t.startsWith(`${cleanTag}/`))) continue;
		}
		const counts = countNoteBlocks(before);
		if (mode === 'refresh-only' && counts.snapshotCount === 0) continue;
		if (mode === 'burn-all' && counts.liveCount === 0 && counts.snapshotCount === 0) continue;

		const summary =
			mode === 'refresh-only'
				? await refreshSnapshotsOnly(before, file.path, evaluator, {
						includeTimestamp: host.settings.includeTimestamp,
						nowIso,
					})
				: await burnMarkdownContent(before, file.path, evaluator, {
						placement: host.settings.placement,
						includeTimestamp: host.settings.includeTimestamp,
						nowIso,
					});
		if (summary.errors.length > 0) errorCount += summary.errors.length;
		if (summary.changed && summary.burnedCount > 0) {
			plans.push({
				path: file.path,
				before,
				after: summary.content,
				burnedCount: summary.burnedCount,
				diff: computeLineDiff(before, summary.content),
			});
		}
	}

	return { plans, errorCount };
}

export async function applyVaultBatchPlans(
	host: AutomationHost,
	plans: BatchNotePlan[],
	label: string,
): Promise<{ updated: number; skipped: number }> {
	const undoFiles: UndoFileSnapshot[] = [];
	let skipped = 0;
	for (const plan of plans) {
		if (host.inFlightPaths.has(plan.path)) {
			skipped++;
			continue;
		}
		const file = host.app.vault.getAbstractFileByPath(plan.path);
		if (!(file instanceof TFile)) continue;
		host.inFlightPaths.add(plan.path);
		try {
			if (await host.writeActiveOrDiskSafely(file, plan.before, plan.after)) {
				undoFiles.push({ path: plan.path, before: plan.before, after: plan.after });
			} else {
				skipped++;
			}
		} finally {
			host.inFlightPaths.delete(plan.path);
		}
	}
	if (undoFiles.length > 0) host.pushUndo(label, undoFiles);
	return { updated: undoFiles.length, skipped };
}

export async function runAutoRefreshOnSave(host: AutomationHost, file: TFile): Promise<boolean> {
	if (host.inFlightPaths.has(file.path)) return false;
	const onSaveRules = host.settings.refreshRules.filter((r) => r.enabled && r.trigger === 'on-save');
	if (onSaveRules.length === 0) return false;
	const fmState = host.getCachedFrontmatterState(file);
	if (fmState.hasCache) {
		if (!fmState.frontmatter || !onSaveRules.some((rule) => matchesFrontmatterRule(fmState.frontmatter!, rule))) {
			return false;
		}
	}

	host.inFlightPaths.add(file.path);
	try {
		const before = await host.readActiveOrDisk(file);
		if (!onSaveRules.some((rule) => matchesPropertyRule(before, rule))) return false;
		if (countNoteBlocks(before).snapshotCount === 0) return false;
		const summary = await refreshSnapshotsOnly(before, file.path, host.createLazyEvaluator(), {
			includeTimestamp: host.settings.includeTimestamp,
			nowIso: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
		});
		if (!summary.changed || summary.burnedCount === 0) return false;
		if (!(await host.writeActiveOrDiskSafely(file, before, summary.content))) return false;
		host.pushUndo(`Auto-refresh ${file.basename}`, [{ path: file.path, before, after: summary.content }]);
		return true;
	} catch {
		return false;
	} finally {
		host.inFlightPaths.delete(file.path);
	}
}

export async function runScheduledIntervalRules(
	host: AutomationHost,
	lastRunMap: Map<string, number>,
	nowMs: number,
	lastEditAt?: Map<string, number>,
): Promise<number> {
	const dueRules = host.settings.refreshRules.filter(
		(r) => r.enabled && r.trigger === 'interval' && nowMs - (lastRunMap.get(r.id) ?? nowMs) >= r.intervalMinutes * 60 * 1000,
	);
	if (dueRules.length === 0) return 0;

	for (const r of dueRules) lastRunMap.set(r.id, nowMs);
	const undoBatch: UndoFileSnapshot[] = [];
	const evaluator = host.createLazyEvaluator();
	const nowIso = new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, 'Z');

	for (const file of host.app.vault.getMarkdownFiles()) {
		if (host.inFlightPaths.has(file.path)) continue;
		if (lastEditAt && nowMs - (lastEditAt.get(file.path) ?? 0) < 5000) continue;
		const fmState = host.getCachedFrontmatterState(file);
		if (fmState.hasCache) {
			if (!fmState.frontmatter || !dueRules.some((rule) => matchesFrontmatterRule(fmState.frontmatter!, rule))) {
				continue;
			}
		}
		host.inFlightPaths.add(file.path);
		try {
			const before = await host.readActiveOrDisk(file);
			if (!dueRules.some((rule) => matchesPropertyRule(before, rule))) continue;
			if (countNoteBlocks(before).snapshotCount === 0) continue;
			const summary = await refreshSnapshotsOnly(before, file.path, evaluator, {
				includeTimestamp: host.settings.includeTimestamp,
				nowIso,
			});
			if (!summary.changed || summary.burnedCount === 0) continue;
			if (await host.writeActiveOrDiskSafely(file, before, summary.content)) {
				undoBatch.push({ path: file.path, before, after: summary.content });
			}
		} catch {
			// Skip unreadable files.
		} finally {
			host.inFlightPaths.delete(file.path);
		}
	}
	if (undoBatch.length > 0) host.pushUndo('Scheduled snapshot refresh', undoBatch);
	return undoBatch.length;
}
