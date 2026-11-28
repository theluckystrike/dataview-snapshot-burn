import { describe, expect, it } from 'vitest';
import vectors from './vectors/dataview-snapshot-burn.json';
import {
	addSelfExclusionToDql,
	buildVaultNoteRecord,
	evaluateLocalDql,
	isTaskDqlQuery,
	parseDqlQuery,
	renderDataviewTaskValues,
} from '../src/dql';
import {
	burnMarkdownContent,
	burnNoteWithLocalEvaluator,
	computeLineDiff,
	countNoteBlocks,
	exportCleanMarkdown,
	matchesPropertyRule,
	refreshSnapshotsOnly,
	unfreezeMarkdownContent,
} from '../src/snapshot';
import type { BurnOptions, PropertyRefreshRule, VaultNoteRecord } from '../src/types';
import { MAX_UNDO_ENTRIES, UndoStack } from '../src/undo';

describe('golden vectors: burnNoteWithLocalEvaluator', () => {
	for (const tc of vectors.cases) {
		it(tc.name, () => {
			const [sourcePath, content, notes, opts] = tc.args as [string, string, VaultNoteRecord[], BurnOptions];
			expect(burnNoteWithLocalEvaluator(sourcePath, content, notes, opts)).toEqual(tc.expected);
		});
	}
});

describe('local DQL parser and evaluator', () => {
	const notes: VaultNoteRecord[] = [
		buildVaultNoteRecord(
			'Projects/Alpha.md',
			'---\nstatus: active\npriority: 1\ntitle: "Core | Engine"\ntags: [project, q4]\n---\n- [ ] Ship v1 #urgent\n- [x] Spec done\n',
		),
		buildVaultNoteRecord(
			'Projects/Beta.md',
			'---\nstatus: draft\npriority: 3\ntags: [project]\n---\n- [ ] Draft docs\n',
		),
		buildVaultNoteRecord('Archive/Old.md', '---\nstatus: archived\npriority: 9\n---\n#archive\n'),
	];

	it('parses TABLE WITHOUT ID with aliases, WHERE, SORT, and LIMIT', () => {
		const parsed = parseDqlQuery(
			'TABLE WITHOUT ID file.name AS "Note", status AS "State" FROM "Projects" WHERE priority >= 1 SORT priority DESC LIMIT 1',
		);
		expect(parsed).not.toBeNull();
		expect(parsed?.withoutId).toBe(true);
		expect(parsed?.columns).toEqual([
			{ expr: 'file.name', alias: 'Note' },
			{ expr: 'status', alias: 'State' },
		]);
		expect(parsed?.limit).toBe(1);
	});

	it('escapes pipe characters in table cells and renders missing values as dash', () => {
		const res = evaluateLocalDql('TABLE title, owner FROM "Projects" SORT priority ASC', notes, 'Index.md');
		expect(res.ok).toBe(true);
		expect(res.markdown).toContain('| [[Alpha]] | Core \\| Engine | - |');
		expect(res.markdown).toContain('| [[Beta]] | - | - |');
	});

	it('evaluates contains() and negation in FROM/WHERE', () => {
		const res = evaluateLocalDql('LIST FROM #project AND -"Archive" WHERE contains(file.tags, "q4")', notes, 'Index.md');
		expect(res.ok).toBe(true);
		expect(res.markdown).toBe('- [[Alpha]]');
	});

	it('returns an error on unsupported query syntax', () => {
		const res = evaluateLocalDql('CALENDAR created FROM "Projects"', notes, 'Index.md');
		expect(res.ok).toBe(false);
		expect(res.error).toContain('Unsupported query syntax');
	});

	it('does not split clauses on FROM, WHERE, SORT, or LIMIT inside quotes, aliases, or tags', () => {
		const workNotes: VaultNoteRecord[] = [
			buildVaultNoteRecord(
				'Notes From Work/Task1.md',
				'---\nstatus: sort-later\ntags:\n- from-web\n---\n- [ ] Real task\n<!-- dv-burn:start id="x" -->\n- [ ] Burned copy #ignored\n<!-- dv-burn:end -->\n',
			),
		];
		const parsed = parseDqlQuery(
			'TABLE status AS "Sort Order" FROM "Notes From Work" AND #from-web WHERE status = "sort-later"',
		);
		expect(parsed?.columns).toEqual([{ expr: 'status', alias: 'Sort Order' }]);
		expect(parsed?.fromClause).toBe('"Notes From Work" AND #from-web');
		expect(parsed?.whereClause).toBe('status = "sort-later"');

		const res = evaluateLocalDql(
			'TABLE status AS "Sort Order" FROM "Notes From Work" AND #from-web WHERE status = "sort-later"',
			workNotes,
			'Index.md',
		);
		expect(res.ok).toBe(true);
		expect(res.markdown).toContain('| [[Task1]] | sort-later |');
		expect(workNotes[0]?.tasks).toHaveLength(1);
		expect(workNotes[0]?.tags).toEqual(['from-web']);
	});

	it('treats empty YAML keys as null and supports quoted AND/OR folder names and #tag needles', () => {
		const rec = buildVaultNoteRecord('Work and Life/Blank.md', '---\nowner:\ndv-auto-burn:\ntags: [project]\n---\nBody\n');
		expect(rec.frontmatter.owner).toBeNull();
		expect(
			matchesPropertyRule('---\ndv-auto-burn:\n---\nBody', {
				id: 'r',
				property: 'dv-auto-burn',
				value: '*',
				trigger: 'on-save',
				intervalMinutes: 15,
				enabled: true,
			}),
		).toBe(false);

		const res = evaluateLocalDql(
			'TABLE owner FROM "Work and Life" WHERE contains(file.tags, "#project")',
			[rec],
			'Index.md',
		);
		expect(res.ok).toBe(true);
		expect(res.markdown).toContain('| [[Blank]] | - |');

		// Parenthesized WHERE / multi-WHERE boolean groups
		const multiRes = evaluateLocalDql(
			'TABLE status, priority FROM "Projects"\nWHERE status = "active" OR status = "draft"\nWHERE priority <= 2',
			notes,
			'Index.md',
		);
		expect(multiRes.ok).toBe(true);
		expect(multiRes.markdown).toContain('| [[Alpha]] | active | 1 |');
		expect(multiRes.markdown).not.toContain('Beta');

		// Explicit false property rule match
		expect(
			matchesPropertyRule('---\ndraft: false\n---\nBody', {
				id: 'rf',
				property: 'draft',
				value: 'false',
				trigger: 'on-save',
				intervalMinutes: 15,
				enabled: true,
			}),
		).toBe(true);

		// Reject unsupported local DQL clauses, sources, functions, and file properties
		expect(evaluateLocalDql('TABLE status FROM "Projects" GROUP BY status', notes, 'Index.md').ok).toBe(false);
		expect(evaluateLocalDql('TABLE status FROM "Projects" FLATTEN tags', notes, 'Index.md').ok).toBe(false);
		expect(evaluateLocalDql('LIST FROM [[Alpha]]', notes, 'Index.md').ok).toBe(false);
		expect(evaluateLocalDql('LIST FROM outgoing([[Alpha]])', notes, 'Index.md').ok).toBe(false);
		expect(evaluateLocalDql('TABLE file.mtime FROM "Projects"', notes, 'Index.md').ok).toBe(false);
		expect(evaluateLocalDql('LIST FROM "Projects" WHERE length(status) > 2', notes, 'Index.md').ok).toBe(false);

		// Self-exclusion injection for Dataview API queries prevents recursive TASK/TABLE growth
		const excluded = addSelfExclusionToDql(
			'TASK FROM "Projects"\nSORT file.name ASC',
			'Projects/Overview.md',
		);
		expect(excluded).toBe('TASK FROM "Projects"\nWHERE file.path != "Projects/Overview.md"\nSORT file.name ASC');

		// Single-line LIMIT inserts self-exclusion BEFORE LIMIT
		const singleLineLimit = addSelfExclusionToDql(
			'TASK FROM "Projects" LIMIT 5',
			'Projects/Overview.md',
		);
		expect(singleLineLimit).toBe('TASK FROM "Projects"\nWHERE file.path != "Projects/Overview.md"\nLIMIT 5');

		// Dotted non-file properties are rejected; Unicode tags work; pure numbers ignored; case-sensitive =
		expect(evaluateLocalDql('TABLE author.name FROM "Projects"', notes, 'Index.md').ok).toBe(false);
		const uni = buildVaultNoteRecord('Notes/Uni.md', 'Body #café #日本語 #123\n');
		expect(uni.tags).toEqual(['café', '日本語']);
		expect(evaluateLocalDql('LIST FROM "Projects" WHERE status = "ACTIVE"', notes, 'Index.md').rowCount).toBe(0);

		// Duplicate note names use path-qualified wikilinks (and escape | in TABLE cells)
		const dupNotes = [
			buildVaultNoteRecord('A/Same.md', '---\nstatus: a\n---\nBody'),
			buildVaultNoteRecord('B/Same.md', '---\nstatus: b\n---\nBody'),
		];
		const dupRes = evaluateLocalDql('LIST', dupNotes, 'Index.md');
		expect(dupRes.markdown).toContain('[[A/Same|Same]]');
		expect(dupRes.markdown).toContain('[[B/Same|Same]]');
		const dupTable = evaluateLocalDql('TABLE status', dupNotes, 'Index.md');
		expect(dupTable.markdown).toContain('| [[A/Same\\|Same]] | a |');
		expect(dupTable.markdown).toContain('| [[B/Same\\|Same]] | b |');

		// Dataview task renderer handles flat, grouped, nested, custom-status tasks and comment-prefixed TASK queries
		expect(isTaskDqlQuery('// active tasks\nTASK FROM "Projects"')).toBe(true);
		const flatRendered = renderDataviewTaskValues(
			[
				{
					path: 'Projects/Alpha.md',
					line: 4,
					text: 'Ship v1\nwith notes',
					status: '-',
					children: [
						{ path: 'Projects/Alpha.md', line: 5, text: 'Subtask', completed: true },
						{ path: 'Projects/Alpha.md', line: 6, text: 'Plain bullet note', task: false },
					],
				},
				// Duplicate top-level copy of child subtask on line 5 must be deduplicated
				{ path: 'Projects/Alpha.md', line: 5, text: 'Subtask', completed: true },
				{ path: 'Projects/Other.md', line: 12, text: 'Ship v1', completed: false },
			],
			(path, line) => path === 'Projects/Other.md' && line >= 10 && line <= 15,
		);
		expect(flatRendered).toBe(
			'- [-] Ship v1 with notes ([[Alpha]])\n  - [x] Subtask ([[Alpha]])\n  - Plain bullet note',
		);

		const groupedRendered = renderDataviewTaskValues(
			[
				{
					key: { path: 'Projects/Alpha.md' },
					rows: [{ path: 'Projects/Alpha.md', line: 4, text: 'Ship v1', completed: false }],
				},
			],
			() => false,
		);
		expect(groupedRendered).toBe('#### [[Alpha]]\n- [ ] Ship v1 ([[Alpha]])');
	});
});

describe('snapshot burn, refresh, unfreeze, diff, rules, export, and undo', () => {
	const notes: VaultNoteRecord[] = [
		buildVaultNoteRecord('Projects/Alpha.md', '---\nstatus: active\npriority: 1\n---\nBody\n'),
		buildVaultNoteRecord('Projects/Beta.md', '---\nstatus: draft\npriority: 2\n---\nBody\n'),
	];

	it('burns only the block under cursor when cursorLine is provided', async () => {
		const content = [
			'```dataview',
			'LIST FROM "Projects"',
			'```',
			'',
			'```dataview',
			'TABLE status FROM "Projects" SORT priority ASC',
			'```',
		].join('\n');

		const res = await burnMarkdownContent(
			content,
			'Index.md',
			(q, sp) => evaluateLocalDql(q, notes, sp),
			{ placement: 'below', includeTimestamp: false, nowIso: '2026-11-26T12:00:00Z', cursorLine: 5 },
		);
		expect(res.burnedCount).toBe(1);
		expect(res.skippedCount).toBe(1);
		expect(res.content).toContain('| [[Alpha]] | active |');
		expect(countNoteBlocks(res.content)).toEqual({ liveCount: 2, snapshotCount: 1, frozenCount: 0 });
	});

	it('refreshes frozen snapshots in place and unfreezes back to live dataview fence', async () => {
		const source = '```dataview\nLIST FROM "Projects"\n```';
		const frozen = await burnMarkdownContent(
			source,
			'Index.md',
			(q, sp) => evaluateLocalDql(q, notes, sp),
			{ placement: 'replace', includeTimestamp: true, nowIso: '2026-11-26T10:00:00Z' },
		);
		expect(frozen.content).toContain('frozen="true"');
		expect(frozen.content).toContain('<!-- dv-burn:source');

		const updatedNotes = [
			...notes,
			buildVaultNoteRecord('Projects/Gamma.md', '---\nstatus: active\npriority: 3\n---\nBody\n'),
		];
		const refreshed = await refreshSnapshotsOnly(
			frozen.content,
			'Index.md',
			(q, sp) => evaluateLocalDql(q, updatedNotes, sp),
			{ includeTimestamp: true, nowIso: '2026-11-26T12:00:00Z' },
		);
		expect(refreshed.changed).toBe(true);
		expect(refreshed.content).toContain('- [[Gamma]]');

		const unfrozen = unfreezeMarkdownContent(refreshed.content);
		expect(unfrozen.restoredCount).toBe(1);
		expect(unfrozen.content).toBe(source);
	});

	it('exports clean Markdown without comment markers or paired live dataview blocks', () => {
		const burned = [
			'# Report',
			'',
			'```dataview',
			'LIST FROM "Projects"',
			'```',
			'<!-- dv-burn:start id="q1" updated="2026-11-26T12:00:00Z" -->',
			'- [[Alpha]]',
			'- [[Beta]]',
			'<!-- dv-burn:end -->',
		].join('\n');

		const clean = exportCleanMarkdown(burned, true);
		expect(clean).not.toContain('dv-burn:');
		expect(clean).not.toContain('```dataview');
		expect(clean).toContain('- [[Alpha]]');
		expect(clean).toContain('- [[Beta]]');
	});

	it('computes accurate line diffs', () => {
		const diff = computeLineDiff('a\nb\nc', 'a\nb2\nc\nd');
		expect(diff.changed).toBe(true);
		expect(diff.added).toBe(2);
		expect(diff.removed).toBe(1);
	});

	it('matches property refresh rules with exact value and wildcard *', () => {
		const note = '---\ndv-auto-burn: true\npublish: ready\n---\nBody';
		const ruleExact: PropertyRefreshRule = {
			id: 'r1',
			property: 'publish',
			value: 'ready',
			trigger: 'on-save',
			intervalMinutes: 15,
			enabled: true,
		};
		const ruleAny: PropertyRefreshRule = {
			id: 'r2',
			property: 'dv-auto-burn',
			value: '*',
			trigger: 'interval',
			intervalMinutes: 10,
			enabled: true,
		};
		expect(matchesPropertyRule(note, ruleExact)).toBe(true);
		expect(matchesPropertyRule(note, ruleAny)).toBe(true);
		expect(matchesPropertyRule(note, { ...ruleExact, enabled: false })).toBe(false);
		expect(matchesPropertyRule(note, { ...ruleExact, value: 'draft' })).toBe(false);
	});

	it('bounds the undo stack at MAX_UNDO_ENTRIES', () => {
		const stack = new UndoStack();
		for (let i = 0; i < MAX_UNDO_ENTRIES + 5; i++) {
			stack.push(`step-${i}`, [{ path: 'A.md', before: `b${i}`, after: `a${i}` }]);
		}
		expect(stack.size()).toBe(MAX_UNDO_ENTRIES);
		expect(stack.pop()?.label).toBe(`step-${MAX_UNDO_ENTRIES + 4}`);
	});

	it('never pairs a live dataview block with an independent frozen snapshot below it', async () => {
		const content = [
			'```dataview',
			'LIST FROM "Projects"',
			'```',
			'',
			'<!-- dv-burn:start id="q2-frozen" updated="2026-11-26T10:00:00Z" frozen="true" -->',
			'<!-- dv-burn:source',
			'TABLE status FROM "Projects" SORT priority ASC',
			'-->',
			'| File | status |',
			'| --- | --- |',
			'| [[Alpha]] | active |',
			'| [[Beta]] | draft |',
			'<!-- dv-burn:end -->',
		].join('\n');

		const res = await burnMarkdownContent(
			content,
			'Index.md',
			(q, sp) => evaluateLocalDql(q, notes, sp),
			{ placement: 'below', includeTimestamp: true, nowIso: '2026-11-26T12:00:00Z', cursorLine: 1 },
		);
		expect(res.burnedCount).toBe(1);
		expect(res.content).toContain('- [[Alpha]]');
		expect(res.content).toContain('id="q2-frozen"');
		expect(res.content).toContain('TABLE status FROM "Projects" SORT priority ASC');

		// Clean export must not strip an unburned live block sitting above a frozen snapshot.
		const clean = exportCleanMarkdown(content, true);
		expect(clean).toContain('```dataview');
		expect(clean).toContain('| [[Alpha]] | active |');
	});

	it('avoids timestamp churn when refreshed snapshot results are unchanged', async () => {
		const source = '```dataview\nLIST FROM "Projects"\n```';
		const first = await burnMarkdownContent(
			source,
			'Index.md',
			(q, sp) => evaluateLocalDql(q, notes, sp),
			{ placement: 'below', includeTimestamp: true, nowIso: '2026-11-26T10:00:00Z' },
		);
		expect(first.changed).toBe(true);

		const second = await refreshSnapshotsOnly(
			first.content,
			'Index.md',
			(q, sp) => evaluateLocalDql(q, notes, sp),
			{ includeTimestamp: true, nowIso: '2026-11-26T12:30:00Z' },
		);
		expect(second.burnedCount).toBe(1);
		expect(second.changed).toBe(false);
		expect(second.content).toBe(first.content);
	});

	it('skips orphaned dv-burn:start markers without deleting prose between snapshots and reports an error', async () => {
		const malformed = [
			'<!-- dv-burn:start id="broken" -->',
			'Important user prose that must never be deleted.',
			'',
			'```dataview',
			'LIST FROM "Projects"',
			'```',
			'<!-- dv-burn:start id="valid" -->',
			'stale',
			'<!-- dv-burn:end -->',
		].join('\n');

		const refreshed = await refreshSnapshotsOnly(
			malformed,
			'Index.md',
			(q, sp) => evaluateLocalDql(q, notes, sp),
			{ includeTimestamp: false, nowIso: '2026-11-26T12:00:00Z' },
		);
		expect(refreshed.errors).toHaveLength(1);
		expect(refreshed.errors[0]).toContain('Malformed snapshot marker on line 1');
		expect(refreshed.content).toContain('Important user prose that must never be deleted.');
		expect(refreshed.content).toContain('- [[Alpha]]');
		expect(refreshed.burnedCount).toBe(1);
	});
});
