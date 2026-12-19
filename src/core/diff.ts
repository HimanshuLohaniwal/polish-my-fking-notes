export interface Position {
	line: number;
	ch: number;
}

export interface TextEdit {
	from: Position;
	to: Position;
	insert: string;
}

export type DiffOp = 'equal' | 'add' | 'remove';

export interface DiffLine {
	op: DiffOp;
	text: string;
}

/**
 * Converts a line/character position into a character offset in `text`.
 */
export function positionToOffset(text: string, position: Position): number {
	const lines = text.split('\n');
	let offset = 0;
	for (let i = 0; i < position.line && i < lines.length; i += 1) {
		offset += (lines[i]?.length ?? 0) + 1;
	}
	return offset + position.ch;
}

/**
 * Applies a TextEdit to a string. Used to verify edits in tests and as a
 * fallback check before touching the live editor.
 */
export function applyTextEdit(oldText: string, edit: TextEdit): string {
	const from = positionToOffset(oldText, edit.from);
	const to = positionToOffset(oldText, edit.to);
	return oldText.slice(0, from) + edit.insert + oldText.slice(to);
}

/**
 * Computes the smallest line-aligned edit that turns oldText into newText, so
 * the cursor outside the edited lines is left untouched and undo is a single
 * step. Falls back to a full-document replacement in rare edge cases (such as
 * removing a trailing newline) where a regional edit cannot express the change.
 */
export function computeTextEdit(oldText: string, newText: string): TextEdit | null {
	if (oldText === newText) {
		return null;
	}

	const oldLines = oldText.split('\n');
	const newLines = newText.split('\n');

	let start = 0;
	while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
		start += 1;
	}

	let oldEnd = oldLines.length;
	let newEnd = newLines.length;
	while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
		oldEnd -= 1;
		newEnd -= 1;
	}

	const lastIndex = oldLines.length - 1;
	const lastLine = oldLines[lastIndex] ?? '';
	const endOfOld: Position = { line: lastIndex, ch: lastLine.length };
	const from: Position = start < oldLines.length ? { line: start, ch: 0 } : endOfOld;
	const to: Position = oldEnd < oldLines.length ? { line: oldEnd, ch: 0 } : endOfOld;

	const replacementLines = newLines.slice(start, newEnd);
	let insert: string;
	if (start >= oldLines.length) {
		// Pure append after the last line.
		insert = '\n' + replacementLines.join('\n');
	} else if (oldEnd < oldLines.length) {
		// The range ends at the start of an existing line, so it includes the
		// newline after every removed line: keep that newline after the replacement.
		insert = replacementLines.length > 0 ? replacementLines.join('\n') + '\n' : '';
	} else {
		// The range runs to the end of the document.
		insert = replacementLines.join('\n');
	}

	const candidate: TextEdit = { from, to, insert };
	if (applyTextEdit(oldText, candidate) === newText) {
		return candidate;
	}

	return {
		from: { line: 0, ch: 0 },
		to: endOfOld,
		insert: newText,
	};
}

/**
 * Line-level diff (LCS) for rendering a readable preview.
 */
export function diffLines(oldText: string, newText: string): DiffLine[] {
	const a = oldText.split('\n');
	const b = newText.split('\n');

	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) {
		start += 1;
	}
	let oldEnd = a.length;
	let newEnd = b.length;
	while (oldEnd > start && newEnd > start && a[oldEnd - 1] === b[newEnd - 1]) {
		oldEnd -= 1;
		newEnd -= 1;
	}

	const result: DiffLine[] = [];
	for (let i = 0; i < start; i += 1) {
		result.push({ op: 'equal', text: a[i] ?? '' });
	}

	const midA = a.slice(start, oldEnd);
	const midB = b.slice(start, newEnd);
	const n = midA.length;
	const m = midB.length;

	if (n * m > 4_000_000) {
		// Very large notes: avoid a huge DP table, show the middle as replaced.
		for (const line of midA) {
			result.push({ op: 'remove', text: line });
		}
		for (const line of midB) {
			result.push({ op: 'add', text: line });
		}
	} else {
		const table: Uint32Array[] = [];
		for (let i = 0; i <= n; i += 1) {
			table.push(new Uint32Array(m + 1));
		}
		for (let i = n - 1; i >= 0; i -= 1) {
			const row = table[i]!;
			const nextRow = table[i + 1]!;
			for (let j = m - 1; j >= 0; j -= 1) {
				row[j] = midA[i] === midB[j] ? nextRow[j + 1]! + 1 : Math.max(nextRow[j]!, row[j + 1]!);
			}
		}
		let i = 0;
		let j = 0;
		while (i < n && j < m) {
			if (midA[i] === midB[j]) {
				result.push({ op: 'equal', text: midA[i] ?? '' });
				i += 1;
				j += 1;
			} else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
				result.push({ op: 'remove', text: midA[i] ?? '' });
				i += 1;
			} else {
				result.push({ op: 'add', text: midB[j] ?? '' });
				j += 1;
			}
		}
		while (i < n) {
			result.push({ op: 'remove', text: midA[i] ?? '' });
			i += 1;
		}
		while (j < m) {
			result.push({ op: 'add', text: midB[j] ?? '' });
			j += 1;
		}
	}

	for (let i = oldEnd; i < a.length; i += 1) {
		result.push({ op: 'equal', text: a[i] ?? '' });
	}
	return result;
}
