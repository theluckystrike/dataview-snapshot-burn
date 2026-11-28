export type SnapshotPlacement = 'below' | 'replace';

export type RefreshTrigger = 'on-save' | 'interval';

export interface PropertyRefreshRule {
	id: string;
	property: string;
	value: string;
	trigger: RefreshTrigger;
	intervalMinutes: number;
	enabled: boolean;
}

export interface DataviewSnapshotBurnSettings {
	placement: SnapshotPlacement;
	includeTimestamp: boolean;
	preferDataviewApi: boolean;
	showStatusBar: boolean;
	stripLiveQueriesOnExport: boolean;
	refreshRules: PropertyRefreshRule[];
}

export interface VaultTaskItem {
	text: string;
	completed: boolean;
	line: number;
	tags: string[];
}

export interface VaultNoteRecord {
	path: string;
	name: string;
	folder: string;
	frontmatter: Record<string, unknown>;
	tags: string[];
	tasks: VaultTaskItem[];
}

export type DqlQueryType = 'TABLE' | 'LIST' | 'TASK';

export interface DqlTableColumn {
	expr: string;
	alias: string;
}

export interface DqlSortSpec {
	expr: string;
	direction: 'ASC' | 'DESC';
}

export interface DqlQuery {
	type: DqlQueryType;
	withoutId: boolean;
	columns: DqlTableColumn[];
	listExpr: string | null;
	fromClause: string | null;
	whereClause: string | null;
	sortSpecs: DqlSortSpec[];
	limit: number | null;
}

export interface DqlEvalResult {
	ok: boolean;
	markdown: string;
	rowCount: number;
	engine: 'dataview' | 'local';
	error?: string;
}

export interface BurnOptions {
	placement: SnapshotPlacement;
	includeTimestamp: boolean;
	nowIso: string;
	cursorLine?: number;
}

export interface BurnSummary {
	content: string;
	changed: boolean;
	burnedCount: number;
	skippedCount: number;
	errors: string[];
}

export interface DiffLine {
	kind: 'context' | 'added' | 'removed';
	text: string;
	oldLine: number | null;
	newLine: number | null;
}

export interface DiffResult {
	lines: DiffLine[];
	added: number;
	removed: number;
	changed: boolean;
}

export interface BatchNotePlan {
	path: string;
	before: string;
	after: string;
	burnedCount: number;
	diff: DiffResult;
}

export interface UndoFileSnapshot {
	path: string;
	before: string;
	after: string;
}

export interface UndoEntry {
	label: string;
	timestamp: number;
	files: UndoFileSnapshot[];
}

export type QueryEvaluator = (query: string, sourcePath: string) => Promise<DqlEvalResult> | DqlEvalResult;
