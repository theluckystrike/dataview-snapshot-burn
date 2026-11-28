import type {
	DqlEvalResult,
	DqlQuery,
	DqlQueryType,
	DqlSortSpec,
	DqlTableColumn,
	VaultNoteRecord,
	VaultTaskItem,
} from './types';

const BURN_START_RE = /^<!--\s*dv-burn:start\b[^>]*-->$/;
const BURN_END_RE = /^<!--\s*dv-burn:end\s*-->$/;

export function normalizeTagName(raw: string): string {
	return raw.trim().replace(/^#+/, '').toLowerCase();
}

export function normalizeFolderPath(raw: string): string {
	return raw.trim().replace(/^\/+|\/+$/g, '');
}

export function parseSimpleFrontmatter(content: string): { frontmatter: Record<string, unknown>; body: string } {
	const normalized = content.replace(/\r\n/g, '\n');
	if (!normalized.startsWith('---\n')) {
		return { frontmatter: {}, body: normalized };
	}
	if (normalized.startsWith('---\n---')) {
		const rest = normalized.slice(7);
		if (rest.length === 0 || rest.startsWith('\n')) {
			return { frontmatter: {}, body: rest.startsWith('\n') ? rest.slice(1) : rest };
		}
	}
	const endIdx = normalized.indexOf('\n---', 4);
	if (endIdx === -1) {
		return { frontmatter: {}, body: normalized };
	}
	const afterEnd = normalized.slice(endIdx + 4);
	if (afterEnd.length > 0 && !afterEnd.startsWith('\n')) {
		return { frontmatter: {}, body: normalized };
	}
	const yamlBlock = normalized.slice(4, endIdx);
	const body = afterEnd.startsWith('\n') ? afterEnd.slice(1) : afterEnd;
	return { frontmatter: parseYamlLines(yamlBlock), body };
}

function parseScalar(raw: string): unknown {
	const trimmed = raw.trim();
	if (trimmed === '' || trimmed === 'null' || trimmed === '~') return null;
	if (trimmed === 'true') return true;
	if (trimmed === 'false') return false;
	if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
		(trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
	) {
		return trimmed.slice(1, -1);
	}
	if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
		const inner = trimmed.slice(1, -1).trim();
		if (inner.length === 0) return [];
		return inner.split(',').map((item) => parseScalar(item));
	}
	return trimmed;
}

function parseYamlLines(yamlText: string): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	const lines = yamlText.split('\n');
	let currentListKey: string | null = null;
	for (const line of lines) {
		const trimmed = line.trim();
		if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
		if (currentListKey && /^\s*-\s+/.test(line)) {
			const itemText = line.replace(/^\s*-\s+/, '');
			const existing = out[currentListKey];
			if (Array.isArray(existing)) {
				existing.push(parseScalar(itemText));
			} else {
				out[currentListKey] = [parseScalar(itemText)];
			}
			continue;
		}
		currentListKey = null;
		const colonIdx = line.indexOf(':');
		if (colonIdx <= 0) continue;
		const key = line.slice(0, colonIdx).trim();
		const rest = line.slice(colonIdx + 1).trim();
		if (key.length === 0) continue;
		if (rest.length === 0) {
			out[key] = null;
			currentListKey = key;
		} else {
			out[key] = parseScalar(rest);
		}
	}
	return out;
}

export function extractTagsFromContent(frontmatter: Record<string, unknown>, body: string): string[] {
	const tags = new Set<string>();
	const fmTags = frontmatter.tags ?? frontmatter.tag;
	if (Array.isArray(fmTags)) {
		for (const t of fmTags) {
			if (typeof t === 'string' && t.trim().length > 0) {
				tags.add(normalizeTagName(t));
			}
		}
	} else if (typeof fmTags === 'string') {
		for (const part of fmTags.split(/[\s,]+/)) {
			if (part.trim().length > 0) tags.add(normalizeTagName(part));
		}
	}

	let inFence = false;
	let inBurn = false;
	for (const line of body.split('\n')) {
		const trimmed = line.trim();
		if (BURN_START_RE.test(trimmed)) {
			inBurn = true;
			continue;
		}
		if (BURN_END_RE.test(trimmed)) {
			inBurn = false;
			continue;
		}
		if (inBurn) continue;
		if (/^\s*(`{3,}|~{3,})/.test(line)) {
			inFence = !inFence;
			continue;
		}
		if (inFence) continue;
		const stripped = line.replace(/`[^`]*`/g, '');
		const matches = stripped.matchAll(/(?:^|[\s(])#([\p{L}\p{N}_/-]+)/gu);
		for (const m of matches) {
			if (m[1] && !/^\d+$/.test(m[1])) tags.add(normalizeTagName(m[1]));
		}
	}
	return [...tags].sort();
}

export function extractTasksFromBody(body: string): VaultTaskItem[] {
	const tasks: VaultTaskItem[] = [];
	const lines = body.split('\n');
	let inFence = false;
	let inBurn = false;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? '';
		const trimmed = line.trim();
		if (BURN_START_RE.test(trimmed)) {
			inBurn = true;
			continue;
		}
		if (BURN_END_RE.test(trimmed)) {
			inBurn = false;
			continue;
		}
		if (inBurn) continue;
		if (/^\s*(`{3,}|~{3,})/.test(line)) {
			inFence = !inFence;
			continue;
		}
		if (inFence) continue;
		const match = /^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/.exec(line);
		if (!match) continue;
		const mark = match[1] ?? ' ';
		const text = (match[2] ?? '').trim();
		const taskTags: string[] = [];
		for (const tm of text.matchAll(/(?:^|\s)#([A-Za-z0-9_/-]+)/g)) {
			if (tm[1]) taskTags.push(normalizeTagName(tm[1]));
		}
		tasks.push({
			text,
			completed: mark.toLowerCase() === 'x',
			line: i + 1,
			tags: taskTags,
		});
	}
	return tasks;
}

export function buildVaultNoteRecord(path: string, content: string): VaultNoteRecord {
	const normalizedPath = path.replace(/\\/g, '/').replace(/^\/+/, '');
	const lastSlash = normalizedPath.lastIndexOf('/');
	const folder = lastSlash === -1 ? '' : normalizedPath.slice(0, lastSlash);
	const fileName = lastSlash === -1 ? normalizedPath : normalizedPath.slice(lastSlash + 1);
	const name = fileName.endsWith('.md') ? fileName.slice(0, -3) : fileName;
	const { frontmatter, body } = parseSimpleFrontmatter(content);
	const tags = extractTagsFromContent(frontmatter, body);
	const tasks = extractTasksFromBody(body);
	return { path: normalizedPath, name, folder, frontmatter, tags, tasks };
}

function splitTopLevelCommas(input: string): string[] {
	const parts: string[] = [];
	let current = '';
	let quote: '"' | "'" | null = null;
	let depth = 0;
	for (let i = 0; i < input.length; i++) {
		const ch = input[i] ?? '';
		if (quote) {
			current += ch;
			if (ch === quote && input[i - 1] !== '\\') quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			current += ch;
			continue;
		}
		if (ch === '(') depth++;
		else if (ch === ')' && depth > 0) depth--;
		if (ch === ',' && depth === 0) {
			if (current.trim().length > 0) parts.push(current.trim());
			current = '';
		} else {
			current += ch;
		}
	}
	if (current.trim().length > 0) parts.push(current.trim());
	return parts;
}

function parseColumns(raw: string): DqlTableColumn[] {
	const trimmed = raw.trim();
	if (trimmed.length === 0) return [];
	return splitTopLevelCommas(trimmed).map((part) => {
		const aliasMatch = /^(.+?)\s+AS\s+(?:"([^"]+)"|'([^']+)'|(\S+))$/i.exec(part);
		if (aliasMatch) {
			const expr = (aliasMatch[1] ?? '').trim();
			const alias = (aliasMatch[2] ?? aliasMatch[3] ?? aliasMatch[4] ?? expr).trim();
			return { expr, alias };
		}
		return { expr: part.trim(), alias: part.trim() };
	});
}

function parseSortSpecs(raw: string): DqlSortSpec[] {
	return splitTopLevelCommas(raw).map((part) => {
		const m = /^(.+?)\s+(ASC|DESC)$/i.exec(part.trim());
		if (m) {
			return {
				expr: (m[1] ?? '').trim(),
				direction: (m[2] ?? 'ASC').toUpperCase() === 'DESC' ? 'DESC' : 'ASC',
			};
		}
		return { expr: part.trim(), direction: 'ASC' };
	});
}

const CLAUSE_KEYWORDS = new Set(['FROM', 'WHERE', 'SORT', 'LIMIT']);
const UNSUPPORTED_CLAUSES = new Set(['FLATTEN', 'GROUP']);
const SUPPORTED_FILE_FIELDS = new Set(['file.name', 'file.link', 'file.path', 'file.folder', 'file.tags']);

function hasUnsupportedClauseOutsideQuotes(joined: string): string | null {
	let quote: '"' | "'" | null = null;
	let i = 0;
	while (i < joined.length) {
		const ch = joined[i] ?? '';
		if (quote) {
			if (ch === quote && joined[i - 1] !== '\\') quote = null;
			i++;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			i++;
			continue;
		}
		if (ch === '#') {
			i++;
			while (i < joined.length && /[A-Za-z0-9_/-]/.test(joined[i] ?? '')) i++;
			continue;
		}
		if (/[A-Za-z]/.test(ch)) {
			const prev = i > 0 ? (joined[i - 1] ?? '') : ' ';
			if (/\s/.test(prev)) {
				let end = i;
				while (end < joined.length && /[A-Za-z0-9_-]/.test(joined[end] ?? '')) end++;
				const word = joined.slice(i, end).toUpperCase();
				const next = end < joined.length ? (joined[end] ?? '') : ' ';
				if (UNSUPPORTED_CLAUSES.has(word) && (next === '' || /\s/.test(next))) {
					if (word === 'FLATTEN') return 'FLATTEN';
					if (word === 'GROUP' && /^\s+BY\b/i.test(joined.slice(end))) return 'GROUP BY';
				}
				i = end;
				continue;
			}
		}
		i++;
	}
	return null;
}

function findUnsupportedFunction(expr: string): string | null {
	let quote: '"' | "'" | null = null;
	let i = 0;
	while (i < expr.length) {
		const ch = expr[i] ?? '';
		if (quote) {
			if (ch === quote && expr[i - 1] !== '\\') quote = null;
			i++;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			i++;
			continue;
		}
		if (/[A-Za-z_]/.test(ch)) {
			let end = i;
			while (end < expr.length && /[A-Za-z0-9_.]/.test(expr[end] ?? '')) end++;
			const ident = expr.slice(i, end);
			let k = end;
			while (k < expr.length && /\s/.test(expr[k] ?? '')) k++;
			if ((expr[k] ?? '') === '(') {
				const lowerIdent = ident.toLowerCase();
				if (lowerIdent !== 'contains' && lowerIdent !== 'and' && lowerIdent !== 'or' && lowerIdent !== 'not') {
					return `${ident}()`;
				}
			} else if (ident.includes('.') && !SUPPORTED_FILE_FIELDS.has(ident.toLowerCase())) {
				return ident;
			}
			i = end;
			continue;
		}
		i++;
	}
	return null;
}

function validateFromClauseSupported(fromClause: string | null): string | null {
	if (!fromClause || fromClause.trim().length === 0) return null;
	const orGroups = splitTopLevelLogical(fromClause, 'OR');
	for (const group of orGroups) {
		const andTerms = splitTopLevelLogical(group, 'AND');
		for (const rawTerm of andTerms) {
			let term = rawTerm.trim();
			if (term.startsWith('-') || term.startsWith('!')) term = term.slice(1).trim();
			const inner = stripOuterParens(term);
			if (inner !== null) {
				const nestedErr = validateFromClauseSupported(inner);
				if (nestedErr) return nestedErr;
				continue;
			}
			const isFolder =
				(term.startsWith('"') && term.endsWith('"') && term.length >= 2) ||
				(term.startsWith("'") && term.endsWith("'") && term.length >= 2);
			const isTag = term.startsWith('#') && term.length > 1;
			if (!isFolder && !isTag) {
				return `Unsupported local DQL FROM source "${term}". Install the Dataview plugin to evaluate this query.`;
			}
		}
	}
	return null;
}

export function addSelfExclusionToDql(rawQuery: string, sourcePath: string): string {
	const cleanPath = sourcePath.replace(/\\/g, '/').replace(/^\/+/, '');
	if (cleanPath.length === 0) return rawQuery;
	const escaped = cleanPath.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
	const exclusion = `WHERE file.path != "${escaped}"`;
	const normalized = rawQuery.replace(/\r\n/g, '\n');
	if (normalized.includes(`"${escaped}"`) && /file\.path\s*!=/i.test(normalized)) {
		return normalized;
	}

	const headMatch = /^(TABLE|LIST|TASK)\b/i.exec(normalized.trimStart());
	const startOffset = headMatch ? normalized.indexOf(headMatch[0]) + headMatch[0].length : 0;
	const tokens = findClauseTokens(normalized, startOffset);
	const tailToken = tokens.find((t) => t.keyword === 'SORT' || t.keyword === 'LIMIT');
	const groupIdx = (() => {
		const m = /\bGROUP\s+BY\b/i.exec(normalized);
		return m ? m.index : -1;
	})();

	let insertPos = normalized.length;
	if (tailToken && tailToken.index < insertPos) insertPos = tailToken.index;
	if (groupIdx !== -1 && groupIdx < insertPos) insertPos = groupIdx;

	const before = normalized.slice(0, insertPos).trimEnd();
	const after = normalized.slice(insertPos).trimStart();
	return after.length > 0 ? `${before}\n${exclusion}\n${after}` : `${before}\n${exclusion}`;
}

function findClauseTokens(joined: string, startOffset: number): Array<{ keyword: string; index: number }> {
	const tokens: Array<{ keyword: string; index: number }> = [];
	let quote: '"' | "'" | null = null;
	let depth = 0;
	let i = startOffset;

	while (i < joined.length) {
		const ch = joined[i] ?? '';
		if (quote) {
			if (ch === quote && joined[i - 1] !== '\\') quote = null;
			i++;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			i++;
			continue;
		}
		if (ch === '(') {
			depth++;
			i++;
			continue;
		}
		if (ch === ')' && depth > 0) {
			depth--;
			i++;
			continue;
		}
		if (ch === '#') {
			// Skip tag token so #from-web or #sort-order is never treated as a clause keyword.
			i++;
			while (i < joined.length && /[A-Za-z0-9_/-]/.test(joined[i] ?? '')) i++;
			continue;
		}
		if (depth === 0 && /[A-Za-z]/.test(ch)) {
			const prev = i > 0 ? (joined[i - 1] ?? '') : ' ';
			if (/\s/.test(prev)) {
				let end = i;
				while (end < joined.length && /[A-Za-z0-9_-]/.test(joined[end] ?? '')) end++;
				const word = joined.slice(i, end).toUpperCase();
				const next = end < joined.length ? (joined[end] ?? '') : ' ';
				if (CLAUSE_KEYWORDS.has(word) && (next === '' || /\s/.test(next))) {
					tokens.push({ keyword: word, index: i });
				}
				i = end;
				continue;
			}
		}
		i++;
	}
	return tokens;
}

export function parseDqlQuery(rawQuery: string): DqlQuery | null {
	const lines = rawQuery
		.replace(/\r\n/g, '\n')
		.split('\n')
		.map((l) => l.trim())
		.filter((l) => l.length > 0 && !l.startsWith('//'));
	if (lines.length === 0) return null;

	const joined = lines.join('\n');
	const headMatch = /^(TABLE|LIST|TASK)\b/i.exec(joined);
	if (!headMatch) return null;
	const type = (headMatch[1] ?? 'TABLE').toUpperCase() as DqlQueryType;

	const tokens = findClauseTokens(joined, headMatch[0].length);
	const firstClauseIndex = tokens[0]?.index ?? joined.length;
	let headerRest = joined.slice(headMatch[0].length, firstClauseIndex).trim();

	let withoutId = false;
	if (type === 'TABLE') {
		const withoutMatch = /^WITHOUT\s+ID\b/i.exec(headerRest);
		if (withoutMatch) {
			withoutId = true;
			headerRest = headerRest.slice(withoutMatch[0].length).trim();
		}
	}

	const columns = type === 'TABLE' ? parseColumns(headerRest) : [];
	const listExpr = type === 'LIST' && headerRest.length > 0 ? headerRest : null;

	let fromClause: string | null = null;
	let whereClause: string | null = null;
	const sortSpecs: DqlSortSpec[] = [];
	let limit: number | null = null;

	for (let i = 0; i < tokens.length; i++) {
		const tok = tokens[i]!;
		const nextIdx = tokens[i + 1]?.index ?? joined.length;
		const body = joined.slice(tok.index + tok.keyword.length, nextIdx).trim();
		if (tok.keyword === 'FROM') {
			fromClause = body.length > 0 ? body : null;
		} else if (tok.keyword === 'WHERE') {
			whereClause = whereClause ? `(${whereClause}) AND (${body})` : body;
		} else if (tok.keyword === 'SORT') {
			sortSpecs.push(...parseSortSpecs(body));
		} else if (tok.keyword === 'LIMIT') {
			const parsed = Number.parseInt(body, 10);
			if (Number.isFinite(parsed) && parsed >= 0) limit = parsed;
		}
	}

	return {
		type,
		withoutId,
		columns,
		listExpr,
		fromClause,
		whereClause,
		sortSpecs,
		limit,
	};
}

function stripOuterParens(expr: string): string | null {
	const trimmed = expr.trim();
	if (!trimmed.startsWith('(') || !trimmed.endsWith(')')) return null;
	let depth = 0;
	let quote: '"' | "'" | null = null;
	for (let i = 0; i < trimmed.length; i++) {
		const ch = trimmed[i] ?? '';
		if (quote) {
			if (ch === quote && trimmed[i - 1] !== '\\') quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '(') depth++;
		else if (ch === ')') {
			depth--;
			if (depth === 0 && i < trimmed.length - 1) return null;
		}
	}
	return depth === 0 ? trimmed.slice(1, -1).trim() : null;
}

function matchesFromTerm(note: VaultNoteRecord, rawTerm: string): boolean {
	let term = rawTerm.trim();
	if (term.length === 0) return true;
	let negated = false;
	if (term.startsWith('-') || term.startsWith('!')) {
		negated = true;
		term = term.slice(1).trim();
	}
	const inner = stripOuterParens(term);
	if (inner !== null) {
		const res = matchesFromClause(note, inner);
		return negated ? !res : res;
	}
	let matched = false;
	if ((term.startsWith('"') && term.endsWith('"')) || (term.startsWith("'") && term.endsWith("'"))) {
		const folder = normalizeFolderPath(term.slice(1, -1));
		if (folder.length === 0) {
			matched = true;
		} else {
			const noteFolder = normalizeFolderPath(note.folder).toLowerCase();
			const target = folder.toLowerCase();
			matched = noteFolder === target || noteFolder.startsWith(`${target}/`);
		}
	} else if (term.startsWith('#')) {
		const targetTag = normalizeTagName(term);
		matched = note.tags.some((t) => t === targetTag || t.startsWith(`${targetTag}/`));
	}
	return negated ? !matched : matched;
}

function splitTopLevelLogical(expr: string, keyword: 'AND' | 'OR'): string[] {
	const parts: string[] = [];
	let current = '';
	let quote: '"' | "'" | null = null;
	let depth = 0;
	const kwLen = keyword.length;
	let i = 0;
	while (i < expr.length) {
		const ch = expr[i] ?? '';
		if (quote) {
			current += ch;
			if (ch === quote && expr[i - 1] !== '\\') quote = null;
			i++;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			current += ch;
			i++;
			continue;
		}
		if (ch === '(') {
			depth++;
			current += ch;
			i++;
			continue;
		}
		if (ch === ')' && depth > 0) {
			depth--;
			current += ch;
			i++;
			continue;
		}
		if (
			depth === 0 &&
			i > 0 &&
			/\s/.test(expr[i - 1] ?? '') &&
			expr.slice(i, i + kwLen).toUpperCase() === keyword &&
			i + kwLen < expr.length &&
			/\s/.test(expr[i + kwLen] ?? '')
		) {
			if (current.trim().length > 0) parts.push(current.trim());
			current = '';
			i += kwLen;
			continue;
		}
		current += ch;
		i++;
	}
	if (current.trim().length > 0) parts.push(current.trim());
	return parts;
}

function matchesFromClause(note: VaultNoteRecord, fromClause: string | null): boolean {
	if (!fromClause || fromClause.trim().length === 0) return true;
	const orGroups = splitTopLevelLogical(fromClause, 'OR');
	return orGroups.some((group) => {
		const andTerms = splitTopLevelLogical(group, 'AND');
		return andTerms.every((term) => matchesFromTerm(note, term));
	});
}

function resolveNoteField(note: VaultNoteRecord, expr: string, task?: VaultTaskItem): unknown {
	const clean = expr.trim();
	const lower = clean.toLowerCase();
	if (lower === 'file.name') return note.name;
	if (lower === 'file.link') return `[[${note.name}]]`;
	if (lower === 'file.path') return note.path;
	if (lower === 'file.folder') return note.folder;
	if (lower === 'file.tags') return note.tags;
	if (task) {
		if (lower === 'completed' || lower === 'checked') return task.completed;
		if (lower === 'text') return task.text;
		if (lower === 'line') return task.line;
		if (lower === 'tags') return task.tags;
	}
	if (clean in note.frontmatter) return note.frontmatter[clean];
	for (const [k, v] of Object.entries(note.frontmatter)) {
		if (k.toLowerCase() === lower) return v;
	}
	return undefined;
}

function parseLiteral(raw: string): unknown {
	const trimmed = raw.trim();
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
		(trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
	) {
		return trimmed.slice(1, -1);
	}
	if (trimmed === 'true') return true;
	if (trimmed === 'false') return false;
	if (trimmed === 'null') return null;
	if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
	return trimmed;
}

function unknownToText(v: unknown): string {
	if (v === null || v === undefined) return '';
	if (typeof v === 'string') return v;
	if (typeof v === 'number' || typeof v === 'boolean') return String(v);
	if (Array.isArray(v)) return v.map((item) => unknownToText(item)).join(', ');
	return JSON.stringify(v);
}

function evaluateWhereAtom(note: VaultNoteRecord, rawAtom: string, task?: VaultTaskItem): boolean {
	const atom = rawAtom.trim();
	if (atom.length === 0) return true;

	const inner = stripOuterParens(atom);
	if (inner !== null) {
		return matchesWhereClause(note, inner, task);
	}
	if (atom.startsWith('!')) {
		const negatedInner = stripOuterParens(atom.slice(1));
		if (negatedInner !== null) {
			return !matchesWhereClause(note, negatedInner, task);
		}
	}

	const containsMatch = /^(!?)\s*contains\s*\(\s*([^,]+?)\s*,\s*(.+?)\s*\)$/i.exec(atom);
	if (containsMatch) {
		const negate = containsMatch[1] === '!';
		const fieldExpr = (containsMatch[2] ?? '').trim();
		const haystack = resolveNoteField(note, fieldExpr, task);
		const rawNeedle = unknownToText(parseLiteral(containsMatch[3] ?? '')).toLowerCase();
		const needle = fieldExpr.toLowerCase().endsWith('tags') ? rawNeedle.replace(/^#+/, '') : rawNeedle;
		let found = false;
		if (Array.isArray(haystack)) {
			found = haystack.some((item) => {
				const s = unknownToText(item).toLowerCase();
				return s === needle || s.includes(needle);
			});
		} else if (typeof haystack === 'string') {
			found = haystack.toLowerCase().includes(needle);
		}
		return negate ? !found : found;
	}

	const cmpMatch = /^(.+?)\s*(!=|>=|<=|=|>|<)\s*(.+)$/.exec(atom);
	if (cmpMatch) {
		const left = resolveNoteField(note, cmpMatch[1] ?? '', task);
		const op = cmpMatch[2] ?? '=';
		const right = parseLiteral(cmpMatch[3] ?? '');
		if (op === '=') {
			return left === right;
		}
		if (op === '!=') {
			return left !== right;
		}
		if (left === undefined || left === null || right === undefined || right === null) return false;
		if (typeof left === 'number' && typeof right === 'number') {
			if (op === '>') return left > right;
			if (op === '>=') return left >= right;
			if (op === '<') return left < right;
			if (op === '<=') return left <= right;
		}
		const ls = unknownToText(left);
		const rs = unknownToText(right);
		if (op === '>') return ls > rs;
		if (op === '>=') return ls >= rs;
		if (op === '<') return ls < rs;
		if (op === '<=') return ls <= rs;
	}

	if (atom.startsWith('!')) {
		const val = resolveNoteField(note, atom.slice(1), task);
		return !val;
	}
	return Boolean(resolveNoteField(note, atom, task));
}

function matchesWhereClause(note: VaultNoteRecord, whereClause: string | null, task?: VaultTaskItem): boolean {
	if (!whereClause || whereClause.trim().length === 0) return true;
	const orGroups = splitTopLevelLogical(whereClause, 'OR');
	return orGroups.some((group) => {
		const andAtoms = splitTopLevelLogical(group, 'AND');
		return andAtoms.every((atom) => evaluateWhereAtom(note, atom, task));
	});
}

function compareValues(a: unknown, b: unknown): number {
	if (a === b) return 0;
	if (a === undefined || a === null) return 1;
	if (b === undefined || b === null) return -1;
	if (typeof a === 'number' && typeof b === 'number') return a - b;
	return unknownToText(a).localeCompare(unknownToText(b), undefined, { numeric: true, sensitivity: 'base' });
}

function escapeTableCell(value: unknown): string {
	if (value === undefined || value === null || value === '') return '-';
	const raw = unknownToText(value);
	return raw.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function formatNoteLink(note: VaultNoteRecord, duplicateNames: Set<string>): string {
	if (duplicateNames.has(note.name.toLowerCase())) {
		const noExt = note.path.endsWith('.md') ? note.path.slice(0, -3) : note.path;
		return `[[${noExt}|${note.name}]]`;
	}
	return `[[${note.name}]]`;
}

export interface DataviewTaskObj {
	path: string;
	line: number;
	text: string;
	task?: boolean;
	status?: string;
	completed?: boolean;
	checked?: boolean;
	children?: DataviewTaskObj[];
}

export interface DataviewGroupObj {
	key: unknown;
	rows: unknown[];
}

export function isTaskDqlQuery(rawQuery: string): boolean {
	const firstCodeLine = rawQuery
		.replace(/\r\n/g, '\n')
		.split('\n')
		.map((l) => l.trim())
		.find((l) => l.length > 0 && !l.startsWith('//'));
	return firstCodeLine !== undefined && /^TASK\b/i.test(firstCodeLine);
}

function isDataviewTaskObj(v: unknown): v is DataviewTaskObj {
	if (!v || typeof v !== 'object') return false;
	const r = v as Record<string, unknown>;
	return typeof r.path === 'string' && typeof r.line === 'number' && typeof r.text === 'string';
}

function isDataviewGroupObj(v: unknown): v is DataviewGroupObj {
	if (!v || typeof v !== 'object') return false;
	const r = v as Record<string, unknown>;
	return 'key' in r && Array.isArray(r.rows);
}

export function collectTaskPathsFromValues(values: unknown[], out = new Set<string>()): Set<string> {
	for (const item of values) {
		if (isDataviewGroupObj(item)) {
			collectTaskPathsFromValues(item.rows, out);
		} else if (isDataviewTaskObj(item)) {
			out.add(item.path);
			if (Array.isArray(item.children)) collectTaskPathsFromValues(item.children, out);
		}
	}
	return out;
}

function formatTaskSourceLink(path: string): string {
	const norm = path.replace(/\\/g, '/').replace(/^\/+/, '');
	const lastSlash = norm.lastIndexOf('/');
	const fileName = lastSlash === -1 ? norm : norm.slice(lastSlash + 1);
	const base = fileName.endsWith('.md') ? fileName.slice(0, -3) : fileName;
	return `[[${base}]]`;
}

function collectChildTaskKeys(values: unknown[], out = new Set<string>()): Set<string> {
	for (const item of values) {
		if (isDataviewGroupObj(item)) {
			collectChildTaskKeys(item.rows, out);
		} else if (isDataviewTaskObj(item) && Array.isArray(item.children)) {
			for (const child of item.children) {
				if (isDataviewTaskObj(child)) {
					out.add(`${child.path}:${child.line}`);
					if (Array.isArray(child.children)) collectChildTaskKeys([child], out);
				}
			}
		}
	}
	return out;
}

function renderTaskTree(
	task: DataviewTaskObj,
	indent: string,
	isLineInBurnRegion: (path: string, zeroBasedLine: number) => boolean,
): string[] {
	if (isLineInBurnRegion(task.path, task.line)) return [];
	const cleanText = task.text.replace(/\r?\n+/g, ' ').trim();
	const isPlainListItem = task.task === false;
	const line = isPlainListItem
		? `${indent}- ${cleanText}`
		: (() => {
				const done = task.completed === true || task.checked === true;
				const statusChar = typeof task.status === 'string' && task.status.length === 1 ? task.status : done ? 'x' : ' ';
				const suffix = cleanText.includes('[[') ? '' : ` (${formatTaskSourceLink(task.path)})`;
				return `${indent}- [${statusChar}] ${cleanText}${suffix}`;
			})();
	const lines = [line];
	if (Array.isArray(task.children)) {
		for (const child of task.children) {
			if (isDataviewTaskObj(child)) {
				lines.push(...renderTaskTree(child, `${indent}  `, isLineInBurnRegion));
			}
		}
	}
	return lines;
}

function formatGroupHeading(key: unknown): string {
	if (key && typeof key === 'object' && 'path' in key && typeof (key as { path?: unknown }).path === 'string') {
		return formatTaskSourceLink((key as { path: string }).path);
	}
	const text = unknownToText(key).trim();
	return text.length > 0 ? text : 'Group';
}

export function renderDataviewTaskValues(
	values: unknown[],
	isLineInBurnRegion: (path: string, zeroBasedLine: number) => boolean,
	childKeys = collectChildTaskKeys(values),
): string {
	const out: string[] = [];
	for (const item of values) {
		if (isDataviewGroupObj(item)) {
			const groupLines: string[] = [];
			for (const row of item.rows) {
				if (isDataviewTaskObj(row)) {
					if (childKeys.has(`${row.path}:${row.line}`)) continue;
					groupLines.push(...renderTaskTree(row, '', isLineInBurnRegion));
				} else if (isDataviewGroupObj(row)) {
					const nested = renderDataviewTaskValues([row], isLineInBurnRegion, childKeys);
					if (nested !== '_No matching tasks._') groupLines.push(nested);
				}
			}
			if (groupLines.length > 0) {
				out.push(`#### ${formatGroupHeading(item.key)}`);
				out.push(...groupLines);
			}
		} else if (isDataviewTaskObj(item)) {
			if (childKeys.has(`${item.path}:${item.line}`)) continue;
			out.push(...renderTaskTree(item, '', isLineInBurnRegion));
		}
	}
	return out.length === 0 ? '_No matching tasks._' : out.join('\n');
}

export function evaluateLocalDql(rawQuery: string, notes: VaultNoteRecord[], sourcePath = ''): DqlEvalResult {
	const unsupportedClause = hasUnsupportedClauseOutsideQuotes(rawQuery.replace(/\r\n/g, '\n'));
	if (unsupportedClause) {
		return {
			ok: false,
			markdown: '',
			rowCount: 0,
			engine: 'local',
			error: `Unsupported local DQL clause "${unsupportedClause}". Install the Dataview plugin to evaluate this query.`,
		};
	}

	const parsed = parseDqlQuery(rawQuery);
	if (!parsed) {
		return {
			ok: false,
			markdown: '',
			rowCount: 0,
			engine: 'local',
			error: 'Unsupported query syntax. Expected TABLE, LIST, or TASK.',
		};
	}

	const fromErr = validateFromClauseSupported(parsed.fromClause);
	if (fromErr) {
		return { ok: false, markdown: '', rowCount: 0, engine: 'local', error: fromErr };
	}

	const exprsToCheck: string[] = [
		...parsed.columns.map((c) => c.expr),
		...(parsed.listExpr ? [parsed.listExpr] : []),
		...(parsed.whereClause ? [parsed.whereClause] : []),
		...parsed.sortSpecs.map((s) => s.expr),
	];
	for (const expr of exprsToCheck) {
		const badFn = findUnsupportedFunction(expr);
		if (badFn) {
			return {
				ok: false,
				markdown: '',
				rowCount: 0,
				engine: 'local',
				error: `Unsupported local DQL expression "${badFn}". Install the Dataview plugin to evaluate this query.`,
			};
		}
	}

	const nameCounts = new Map<string, number>();
	for (const n of notes) {
		const key = n.name.toLowerCase();
		nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
	}
	const duplicateNames = new Set<string>();
	for (const [k, count] of nameCounts) {
		if (count > 1) duplicateNames.add(k);
	}

	const candidateNotes = notes.filter((n) => n.path !== sourcePath && matchesFromClause(n, parsed.fromClause));

	if (parsed.type === 'TASK') {
		const rows: Array<{ note: VaultNoteRecord; task: VaultTaskItem }> = [];
		for (const note of candidateNotes) {
			for (const task of note.tasks) {
				if (matchesWhereClause(note, parsed.whereClause, task)) {
					rows.push({ note, task });
				}
			}
		}
		if (parsed.sortSpecs.length > 0) {
			rows.sort((a, b) => {
				for (const spec of parsed.sortSpecs) {
					const cmp = compareValues(
						resolveNoteField(a.note, spec.expr, a.task),
						resolveNoteField(b.note, spec.expr, b.task),
					);
					if (cmp !== 0) return spec.direction === 'DESC' ? -cmp : cmp;
				}
				return a.note.name.localeCompare(b.note.name);
			});
		} else {
			rows.sort((a, b) => a.note.name.localeCompare(b.note.name) || a.task.line - b.task.line);
		}
		const limited = parsed.limit !== null ? rows.slice(0, parsed.limit) : rows;
		if (limited.length === 0) {
			return { ok: true, markdown: '_No matching tasks._', rowCount: 0, engine: 'local' };
		}
		const md = limited
			.map(({ note, task }) => `- [${task.completed ? 'x' : ' '}] ${task.text} (${formatNoteLink(note, duplicateNames)})`)
			.join('\n');
		return { ok: true, markdown: md, rowCount: limited.length, engine: 'local' };
	}

	const filtered = candidateNotes.filter((n) => matchesWhereClause(n, parsed.whereClause));
	if (parsed.sortSpecs.length > 0) {
		filtered.sort((a, b) => {
			for (const spec of parsed.sortSpecs) {
				const cmp = compareValues(resolveNoteField(a, spec.expr), resolveNoteField(b, spec.expr));
				if (cmp !== 0) return spec.direction === 'DESC' ? -cmp : cmp;
			}
			return a.name.localeCompare(b.name);
		});
	} else {
		filtered.sort((a, b) => a.name.localeCompare(b.name));
	}
	const limited = parsed.limit !== null ? filtered.slice(0, parsed.limit) : filtered;

	if (parsed.type === 'LIST') {
		if (limited.length === 0) {
			return { ok: true, markdown: '_No matching notes._', rowCount: 0, engine: 'local' };
		}
		const md = limited
			.map((note) => {
				const link = formatNoteLink(note, duplicateNames);
				if (!parsed.listExpr) return `- ${link}`;
				const val = resolveNoteField(note, parsed.listExpr);
				const formatted = val === undefined || val === null ? '-' : unknownToText(val);
				return `- ${link}: ${formatted}`;
			})
			.join('\n');
		return { ok: true, markdown: md, rowCount: limited.length, engine: 'local' };
	}

	const headers: string[] = [];
	if (!parsed.withoutId) headers.push('File');
	for (const col of parsed.columns) headers.push(escapeTableCell(col.alias));
	if (headers.length === 0) headers.push('File');

	const sep = headers.map(() => '---');
	const tableLines: string[] = [`| ${headers.join(' | ')} |`, `| ${sep.join(' | ')} |`];
	for (const note of limited) {
		const cells: string[] = [];
		const linkCell = escapeTableCell(formatNoteLink(note, duplicateNames));
		if (!parsed.withoutId) cells.push(linkCell);
		for (const col of parsed.columns) {
			cells.push(escapeTableCell(resolveNoteField(note, col.expr)));
		}
		if (cells.length === 0) cells.push(linkCell);
		tableLines.push(`| ${cells.join(' | ')} |`);
	}
	return { ok: true, markdown: tableLines.join('\n'), rowCount: limited.length, engine: 'local' };
}
