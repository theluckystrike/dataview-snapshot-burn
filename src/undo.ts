import type { UndoEntry, UndoFileSnapshot } from './types';

export const MAX_UNDO_ENTRIES = 20;

export class UndoStack {
	private entries: UndoEntry[] = [];

	push(label: string, files: UndoFileSnapshot[]): void {
		if (files.length === 0) return;
		this.entries.push({
			label,
			timestamp: Date.now(),
			files: files.map((f) => ({ ...f })),
		});
		if (this.entries.length > MAX_UNDO_ENTRIES) {
			this.entries.shift();
		}
	}

	pop(): UndoEntry | undefined {
		return this.entries.pop();
	}

	peek(): UndoEntry | undefined {
		return this.entries[this.entries.length - 1];
	}

	size(): number {
		return this.entries.length;
	}

	clear(): void {
		this.entries = [];
	}
}
