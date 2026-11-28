import { evaluateLocalDql, parseSimpleFrontmatter } from './dql';
import type {
	BurnOptions,
	BurnSummary,
	DiffLine,
	DiffResult,
	DqlEvalResult,
	PropertyRefreshRule,
	QueryEvaluator,
	SnapshotPlacement,
	VaultNoteRecord,
} from './types';

const START_MARKER_RE = /^<!--\s*dv-burn:start\b([^>]*?)-->$/;
const END_MARKER_RE = /^<!--\s*dv-burn:end\s*-->$/;
const SOURCE_START_RE = /^<!--\s*dv-burn:source\s*$/;
const MAX_LCS_SLICE = 1200;

export interface LiveDataviewBlock {
	startLine: number;
	endLine: number;
	query: string;
	fence: string;
}

export interface SnapshotRegion {
	startLine: number;
	endLine: number;
	id: string;
	frozen: boolean;
	sourceQuery: string | null;
}

interface LinePatch {
	startLine: number;
	endLine: number;
	replacement: string[];
}

function hashQueryId(query: string, index: number): string {
	let h = 2166136261;
	for (let i = 0; i < query.length; i++) {
		h ^= query.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	const hex = (h >>> 0).toString(16).padStart(8, '0').slice(0, 6);
	return `q${index + 1}-${hex}`;
}

export function findLiveDataviewBlocks(lines: string[]): LiveDataviewBlock[] {
	const blocks: LiveDataviewBlock[] = [];
	let i = 0;
	while (i < lines.length) {
		const line = lines[i] ?? '';
		const anyFence = /^(\s*)(`{3,}|~{3,})(.*)$/.exec(line);
		if (!anyFence) {
			i++;
			continue;
		}
		const fence = anyFence[2] ?? '```';
		const info = (anyFence[3] ?? '').trim();
		const fenceChar = fence[0] ?? '`';
		const minLen = fence.length;
		const closeRe = new RegExp(`^\\s*${fenceChar === '`' ? '`' : '~'}{${minLen},}\\s*$`);
		let endLine = -1;
		for (let j = i + 1; j < lines.length; j++) {
			if (closeRe.test(lines[j] ?? '')) {
				endLine = j;
				break;
			}
		}
		if (endLine === -1) break;
		if (/^dataview$/i.test(info)) {
			const query = lines.slice(i + 1, endLine).join('\n').trim();
			blocks.push({ startLine: i, endLine, query, fence });
		}
		i = endLine + 1;
	}
	return blocks;
}

export interface SnapshotScanResult {
	regions: SnapshotRegion[];
	orphanedStartLines: number[];
}

export function scanSnapshotRegions(lines: string[]): SnapshotScanResult {
	const regions: SnapshotRegion[] = [];
	const orphanedStartLines: number[] = [];
	let i = 0;
	while (i < lines.length) {
		const rawLine = lines[i] ?? '';
		const fenceOpen = /^(\s*)(`{3,}|~{3,})/.exec(rawLine);
		if (fenceOpen) {
			const fence = fenceOpen[2] ?? '```';
			const ch = fence[0] === '`' ? '`' : '~';
			const closeRe = new RegExp(`^\\s*${ch}{${fence.length},}\\s*$`);
			let j = i + 1;
			while (j < lines.length && !closeRe.test(lines[j] ?? '')) j++;
			i = j + 1;
			continue;
		}
		const line = rawLine.trim();
		const startMatch = START_MARKER_RE.exec(line);
		if (!startMatch) {
			i++;
			continue;
		}
		const attrs = startMatch[1] ?? '';
		const idMatch = /\bid="([^"]+)"/.exec(attrs);
		const frozen = /\bfrozen="true"/.test(attrs);
		let endLine = -1;
		let nextStartLine = -1;
		for (let j = i + 1; j < lines.length; j++) {
			const candidate = (lines[j] ?? '').trim();
			if (START_MARKER_RE.test(candidate)) {
				nextStartLine = j;
				break;
			}
			if (END_MARKER_RE.test(candidate)) {
				endLine = j;
				break;
			}
		}
		if (endLine === -1) {
			// Orphaned start marker: never pair with a later snapshot's end marker.
			orphanedStartLines.push(i + 1);
			if (nextStartLine !== -1) {
				i = nextStartLine;
				continue;
			}
			break;
		}

		let sourceQuery: string | null = null;
		for (let j = i + 1; j < endLine; j++) {
			if (SOURCE_START_RE.test((lines[j] ?? '').trim())) {
				const qLines: string[] = [];
				for (let k = j + 1; k < endLine; k++) {
					const inner = lines[k] ?? '';
					if (inner.trim() === '-->') {
						sourceQuery = qLines.join('\n').trim();
						break;
					}
					qLines.push(inner);
				}
				break;
			}
		}

		regions.push({
			startLine: i,
			endLine,
			id: idMatch?.[1] ?? `q${regions.length + 1}`,
			frozen,
			sourceQuery,
		});
		i = endLine + 1;
	}
	return { regions, orphanedStartLines };
}

export function findSnapshotRegions(lines: string[]): SnapshotRegion[] {
	return scanSnapshotRegions(lines).regions;
}

function buildSnapshotLines(
	id: string,
	markdown: string,
	options: { placement: SnapshotPlacement; includeTimestamp: boolean; nowIso: string; sourceQuery?: string },
): string[] {
	const attrs: string[] = [`id="${id}"`];
	if (options.includeTimestamp && options.nowIso.length > 0) {
		attrs.push(`updated="${options.nowIso}"`);
	}
	if (options.placement === 'replace') {
		attrs.push('frozen="true"');
	}
	const out: string[] = [`<!-- dv-burn:start ${attrs.join(' ')} -->`];
	if (options.placement === 'replace' && options.sourceQuery) {
		out.push('<!-- dv-burn:source');
		out.push(...options.sourceQuery.replace(/-->/g, '--&gt;').split('\n'));
		out.push('-->');
	}
	out.push(...markdown.replace(/\r\n/g, '\n').trimEnd().split('\n'));
	out.push('<!-- dv-burn:end -->');
	return out;
}

/**
 * Compare two snapshot blocks ignoring only the updated="..." attribute on the opening marker.
 * Prevents timestamp-only churn when query results have not changed.
 */
function stripTimestampAttr(line: string): string {
	return line.replace(/\s+updated="[^"]*"/, '');
}

function hasTimestampAttr(line: string): boolean {
	return /\supdated="[^"]*"/.test(line);
}

function snapshotUnchanged(existingLines: string[], candidateLines: string[]): boolean {
	if (existingLines.length !== candidateLines.length) return false;
	for (let i = 0; i < existingLines.length; i++) {
		if (i === 0) {
			const e0 = existingLines[0] ?? '';
			const c0 = candidateLines[0] ?? '';
			if (hasTimestampAttr(e0) !== hasTimestampAttr(c0)) return false;
			if (stripTimestampAttr(e0) !== stripTimestampAttr(c0)) return false;
			continue;
		}
		if ((existingLines[i] ?? '') !== (candidateLines[i] ?? '')) return false;
	}
	return true;
}

/**
 * Only pair a live dataview fence with an immediately following non-frozen snapshot region.
 * Never pair a live fence with an independent frozen snapshot (which carries its own source query).
 */
function findAdjacentSnapshot(lines: string[], afterLine: number, regions: SnapshotRegion[]): SnapshotRegion | null {
	let probe = afterLine + 1;
	while (probe < lines.length && (lines[probe] ?? '').trim().length === 0) {
		probe++;
	}
	const found = regions.find((r) => r.startLine === probe);
	if (!found || found.frozen || found.sourceQuery !== null) {
		return null;
	}
	return found;
}

interface BurnTarget {
	kind: 'live' | 'frozen';
	query: string;
	id: string;
	placement: SnapshotPlacement;
	startLine: number;
	endLine: number;
	liveSlice?: string[];
	existingRegionLines?: string[];
}

function collectBurnTargets(
	lines: string[],
	options: BurnOptions,
): { targets: BurnTarget[]; skippedCount: number; orphanErrors: string[] } {
	const liveBlocks = findLiveDataviewBlocks(lines);
	const { regions: existingRegions, orphanedStartLines } = scanSnapshotRegions(lines);
	const orphanErrors = orphanedStartLines.map(
		(ln) => `Malformed snapshot marker on line ${ln}: missing closing <!-- dv-burn:end -->.`,
	);
	const targets: BurnTarget[] = [];
	const handledRegionStarts = new Set<number>();
	let skippedCount = 0;

	for (let idx = 0; idx < liveBlocks.length; idx++) {
		const block = liveBlocks[idx]!;
		const adjacent = findAdjacentSnapshot(lines, block.endLine, existingRegions);
		if (adjacent) handledRegionStarts.add(adjacent.startLine);
		const coversCursor =
			options.cursorLine === undefined ||
			(options.cursorLine >= block.startLine && options.cursorLine <= (adjacent ? adjacent.endLine : block.endLine));
		if (!coversCursor) {
			skippedCount++;
			continue;
		}
		targets.push({
			kind: 'live',
			query: block.query,
			id: adjacent?.id ?? hashQueryId(block.query, idx),
			placement: options.placement,
			startLine: block.startLine,
			endLine: adjacent ? adjacent.endLine : block.endLine,
			liveSlice: lines.slice(block.startLine, block.endLine + 1),
			existingRegionLines: adjacent ? lines.slice(adjacent.startLine, adjacent.endLine + 1) : undefined,
		});
	}

	for (const region of existingRegions) {
		if (handledRegionStarts.has(region.startLine) || !region.sourceQuery) continue;
		const coversCursor =
			options.cursorLine === undefined ||
			(options.cursorLine >= region.startLine && options.cursorLine <= region.endLine);
		if (!coversCursor) {
			skippedCount++;
			continue;
		}
		targets.push({
			kind: 'frozen',
			query: region.sourceQuery.replace(/--&gt;/g, '-->'),
			id: region.id,
			placement: 'replace',
			startLine: region.startLine,
			endLine: region.endLine,
			existingRegionLines: lines.slice(region.startLine, region.endLine + 1),
		});
	}

	return { targets, skippedCount, orphanErrors };
}

function buildPatchForTarget(
	target: BurnTarget,
	evalResult: DqlEvalResult,
	options: BurnOptions,
): { patch: LinePatch | null; burned: boolean; error?: string } {
	if (!evalResult.ok) {
		return { patch: null, burned: false, error: evalResult.error ?? `Failed to evaluate query ${target.id}.` };
	}
	const snapLines = buildSnapshotLines(target.id, evalResult.markdown, {
		placement: target.placement,
		includeTimestamp: options.includeTimestamp,
		nowIso: options.nowIso,
		sourceQuery: target.query,
	});

	if (target.kind === 'live' && target.placement === 'below') {
		if (target.existingRegionLines && snapshotUnchanged(target.existingRegionLines, snapLines)) {
			return { patch: null, burned: true };
		}
		return {
			patch: {
				startLine: target.startLine,
				endLine: target.endLine,
				replacement: [...(target.liveSlice ?? []), ...snapLines],
			},
			burned: true,
		};
	}

	if (target.kind === 'frozen' && target.existingRegionLines && snapshotUnchanged(target.existingRegionLines, snapLines)) {
		return { patch: null, burned: true };
	}
	return {
		patch: {
			startLine: target.startLine,
			endLine: target.endLine,
			replacement: snapLines,
		},
		burned: true,
	};
}

function applyPatches(normalized: string, lines: string[], patches: LinePatch[]): { content: string; changed: boolean } {
	if (patches.length === 0) return { content: normalized, changed: false };
	patches.sort((a, b) => b.startLine - a.startLine);
	const updated = [...lines];
	for (const patch of patches) {
		updated.splice(patch.startLine, patch.endLine - patch.startLine + 1, ...patch.replacement);
	}
	const nextContent = updated.join('\n');
	return { content: nextContent, changed: nextContent !== normalized };
}

function restoreLineEndings(text: string, hasCrlf: boolean): string {
	return hasCrlf ? text.replace(/\n/g, '\r\n') : text;
}

export async function burnMarkdownContent(
	content: string,
	sourcePath: string,
	evaluator: QueryEvaluator,
	options: BurnOptions,
): Promise<BurnSummary> {
	const hasCrlf = content.includes('\r\n');
	const normalized = content.replace(/\r\n/g, '\n');
	const lines = normalized.split('\n');
	const { targets, skippedCount: initialSkipped, orphanErrors } = collectBurnTargets(lines, options);
	const patches: LinePatch[] = [];
	const errors: string[] = [...orphanErrors];
	let burnedCount = 0;
	let skippedCount = initialSkipped;

	for (const target of targets) {
		const evalResult = await evaluator(target.query, sourcePath);
		const outcome = buildPatchForTarget(target, evalResult, options);
		if (outcome.error) {
			errors.push(outcome.error);
			skippedCount++;
			continue;
		}
		if (outcome.burned) burnedCount++;
		if (outcome.patch) patches.push(outcome.patch);
	}

	const applied = applyPatches(normalized, lines, patches);
	return {
		content: applied.changed ? restoreLineEndings(applied.content, hasCrlf) : content,
		changed: applied.changed,
		burnedCount,
		skippedCount,
		errors,
	};
}

/**
 * Synchronous golden-vector entry point: burns Dataview queries in a note using the local DQL evaluator.
 */
export function burnNoteWithLocalEvaluator(
	sourcePath: string,
	content: string,
	vaultNotes: VaultNoteRecord[],
	options: BurnOptions,
): BurnSummary {
	const normalized = content.replace(/\r\n/g, '\n');
	const lines = normalized.split('\n');
	const { targets, skippedCount: initialSkipped, orphanErrors } = collectBurnTargets(lines, options);
	const patches: LinePatch[] = [];
	const errors: string[] = [...orphanErrors];
	let burnedCount = 0;
	let skippedCount = initialSkipped;

	for (const target of targets) {
		const evalResult = evaluateLocalDql(target.query, vaultNotes, sourcePath);
		const outcome = buildPatchForTarget(target, evalResult, options);
		if (outcome.error) {
			errors.push(outcome.error);
			skippedCount++;
			continue;
		}
		if (outcome.burned) burnedCount++;
		if (outcome.patch) patches.push(outcome.patch);
	}

	const applied = applyPatches(normalized, lines, patches);
	return { content: applied.content, changed: applied.changed, burnedCount, skippedCount, errors };
}

export async function refreshSnapshotsOnly(
	content: string,
	sourcePath: string,
	evaluator: QueryEvaluator,
	options: { includeTimestamp: boolean; nowIso: string },
): Promise<BurnSummary> {
	const hasCrlf = content.includes('\r\n');
	const normalized = content.replace(/\r\n/g, '\n');
	const lines = normalized.split('\n');
	const liveBlocks = findLiveDataviewBlocks(lines);
	const { regions, orphanedStartLines } = scanSnapshotRegions(lines);
	const errors: string[] = orphanedStartLines.map(
		(ln) => `Malformed snapshot marker on line ${ln}: missing closing <!-- dv-burn:end -->.`,
	);

	if (regions.length === 0) {
		return { content, changed: false, burnedCount: 0, skippedCount: 0, errors };
	}

	const patches: LinePatch[] = [];
	let burnedCount = 0;
	let skippedCount = 0;

	for (const region of regions) {
		let query: string | null = region.sourceQuery ? region.sourceQuery.replace(/--&gt;/g, '-->') : null;
		let placement: SnapshotPlacement = region.frozen || region.sourceQuery ? 'replace' : 'below';

		if (!query) {
			const pairedLive = liveBlocks.find(
				(b) => findAdjacentSnapshot(lines, b.endLine, regions)?.startLine === region.startLine,
			);
			if (pairedLive) {
				query = pairedLive.query;
				placement = 'below';
			}
		}

		if (!query) {
			skippedCount++;
			continue;
		}

		const evalResult = await evaluator(query, sourcePath);
		if (!evalResult.ok) {
			errors.push(evalResult.error ?? `Failed to refresh snapshot ${region.id}.`);
			skippedCount++;
			continue;
		}
		const snapLines = buildSnapshotLines(region.id, evalResult.markdown, {
			placement,
			includeTimestamp: options.includeTimestamp,
			nowIso: options.nowIso,
			sourceQuery: query,
		});
		const existingSlice = lines.slice(region.startLine, region.endLine + 1);
		burnedCount++;
		if (!snapshotUnchanged(existingSlice, snapLines)) {
			patches.push({
				startLine: region.startLine,
				endLine: region.endLine,
				replacement: snapLines,
			});
		}
	}

	const applied = applyPatches(normalized, lines, patches);
	return {
		content: applied.changed ? restoreLineEndings(applied.content, hasCrlf) : content,
		changed: applied.changed,
		burnedCount,
		skippedCount,
		errors,
	};
}

export function unfreezeMarkdownContent(content: string): { content: string; restoredCount: number } {
	const hasCrlf = content.includes('\r\n');
	const normalized = content.replace(/\r\n/g, '\n');
	const lines = normalized.split('\n');
	const regions = findSnapshotRegions(lines).filter((r) => r.sourceQuery !== null);
	if (regions.length === 0) {
		return { content, restoredCount: 0 };
	}

	const updated = [...lines];
	for (let i = regions.length - 1; i >= 0; i--) {
		const r = regions[i]!;
		const query = (r.sourceQuery ?? '').replace(/--&gt;/g, '-->');
		const fenceLines = ['```dataview', ...query.split('\n'), '```'];
		updated.splice(r.startLine, r.endLine - r.startLine + 1, ...fenceLines);
	}
	return { content: restoreLineEndings(updated.join('\n'), hasCrlf), restoredCount: regions.length };
}

export function exportCleanMarkdown(content: string, stripLiveQueries = true): string {
	const normalized = content.replace(/\r\n/g, '\n');
	const lines = normalized.split('\n');
	const liveBlocks = findLiveDataviewBlocks(lines);
	const regions = findSnapshotRegions(lines);

	const dropLines = new Set<number>();

	for (const region of regions) {
		dropLines.add(region.startLine);
		dropLines.add(region.endLine);
		for (let j = region.startLine + 1; j < region.endLine; j++) {
			if (SOURCE_START_RE.test((lines[j] ?? '').trim())) {
				dropLines.add(j);
				for (let k = j + 1; k < region.endLine; k++) {
					dropLines.add(k);
					if ((lines[k] ?? '').trim() === '-->') break;
				}
				break;
			}
		}
	}

	if (stripLiveQueries) {
		for (const block of liveBlocks) {
			const adj = findAdjacentSnapshot(lines, block.endLine, regions);
			if (adj) {
				for (let j = block.startLine; j <= block.endLine; j++) {
					dropLines.add(j);
				}
			}
		}
	}

	const kept = lines.filter((_, idx) => !dropLines.has(idx));
	return kept.join('\n').replace(/\n{3,}/g, '\n\n');
}

export function computeLineDiff(before: string, after: string): DiffResult {
	const normBefore = before.replace(/\r\n/g, '\n');
	const normAfter = after.replace(/\r\n/g, '\n');
	const a = normBefore.split('\n');
	const b = normAfter.split('\n');
	if (normBefore === normAfter) {
		return {
			lines: a.map((text, idx) => ({ kind: 'context', text, oldLine: idx + 1, newLine: idx + 1 })),
			added: 0,
			removed: 0,
			changed: false,
		};
	}

	// Trim common prefix and suffix to avoid quadratic work on large notes.
	let prefix = 0;
	while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
		prefix++;
	}
	let suffix = 0;
	while (
		suffix < a.length - prefix &&
		suffix < b.length - prefix &&
		a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
	) {
		suffix++;
	}

	const diffLines: DiffLine[] = [];
	for (let k = 0; k < prefix; k++) {
		diffLines.push({ kind: 'context', text: a[k] ?? '', oldLine: k + 1, newLine: k + 1 });
	}

	const midA = a.slice(prefix, a.length - suffix);
	const midB = b.slice(prefix, b.length - suffix);
	const m = midA.length;
	const n = midB.length;
	let added = 0;
	let removed = 0;

	if (m > MAX_LCS_SLICE || n > MAX_LCS_SLICE) {
		for (let i = 0; i < m; i++) {
			diffLines.push({ kind: 'removed', text: midA[i] ?? '', oldLine: prefix + i + 1, newLine: null });
			removed++;
		}
		for (let j = 0; j < n; j++) {
			diffLines.push({ kind: 'added', text: midB[j] ?? '', oldLine: null, newLine: prefix + j + 1 });
			added++;
		}
	} else {
		const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
		for (let i = m - 1; i >= 0; i--) {
			for (let j = n - 1; j >= 0; j--) {
				if (midA[i] === midB[j]) {
					dp[i]![j] = (dp[i + 1]?.[j + 1] ?? 0) + 1;
				} else {
					dp[i]![j] = Math.max(dp[i + 1]?.[j] ?? 0, dp[i]?.[j + 1] ?? 0);
				}
			}
		}

		let i = 0;
		let j = 0;
		while (i < m && j < n) {
			if (midA[i] === midB[j]) {
				diffLines.push({ kind: 'context', text: midA[i] ?? '', oldLine: prefix + i + 1, newLine: prefix + j + 1 });
				i++;
				j++;
			} else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
				diffLines.push({ kind: 'removed', text: midA[i] ?? '', oldLine: prefix + i + 1, newLine: null });
				removed++;
				i++;
			} else {
				diffLines.push({ kind: 'added', text: midB[j] ?? '', oldLine: null, newLine: prefix + j + 1 });
				added++;
				j++;
			}
		}
		while (i < m) {
			diffLines.push({ kind: 'removed', text: midA[i] ?? '', oldLine: prefix + i + 1, newLine: null });
			removed++;
			i++;
		}
		while (j < n) {
			diffLines.push({ kind: 'added', text: midB[j] ?? '', oldLine: null, newLine: prefix + j + 1 });
			added++;
			j++;
		}
	}

	for (let k = 0; k < suffix; k++) {
		const aIdx = a.length - suffix + k;
		const bIdx = b.length - suffix + k;
		diffLines.push({ kind: 'context', text: a[aIdx] ?? '', oldLine: aIdx + 1, newLine: bIdx + 1 });
	}

	return { lines: diffLines, added, removed, changed: added > 0 || removed > 0 };
}

function scalarToString(v: unknown): string {
	if (typeof v === 'string') return v;
	if (typeof v === 'number' || typeof v === 'boolean') return String(v);
	return JSON.stringify(v);
}

export function matchesFrontmatterRule(frontmatter: Record<string, unknown>, rule: PropertyRefreshRule): boolean {
	if (!rule.enabled) return false;
	const key = rule.property.trim().toLowerCase();
	if (key.length === 0) return false;
	let matchedVal: unknown = undefined;
	for (const [k, v] of Object.entries(frontmatter)) {
		if (k.toLowerCase() === key) {
			matchedVal = v;
			break;
		}
	}
	if (matchedVal === undefined || matchedVal === null || matchedVal === '') {
		return false;
	}
	const expected = rule.value.trim();
	if (expected === '' || expected === '*') {
		if (matchedVal === false) return false;
		if (Array.isArray(matchedVal) && matchedVal.length === 0) return false;
		return true;
	}
	if (Array.isArray(matchedVal)) {
		return matchedVal.some((item) => scalarToString(item).toLowerCase() === expected.toLowerCase());
	}
	return scalarToString(matchedVal).toLowerCase() === expected.toLowerCase();
}

export function matchesPropertyRule(content: string, rule: PropertyRefreshRule): boolean {
	if (!rule.enabled) return false;
	const { frontmatter } = parseSimpleFrontmatter(content);
	return matchesFrontmatterRule(frontmatter, rule);
}

export function countNoteBlocks(content: string): { liveCount: number; snapshotCount: number; frozenCount: number } {
	const lines = content.replace(/\r\n/g, '\n').split('\n');
	const liveBlocks = findLiveDataviewBlocks(lines);
	const regions = findSnapshotRegions(lines);
	const frozenCount = regions.filter((r) => r.frozen || r.sourceQuery !== null).length;
	return { liveCount: liveBlocks.length, snapshotCount: regions.length, frozenCount };
}
