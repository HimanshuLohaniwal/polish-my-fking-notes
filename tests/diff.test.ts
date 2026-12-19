import { describe, expect, it } from 'vitest';
import { applyTextEdit, computeTextEdit, diffLines, positionToOffset } from '../src/core/diff';

describe('computeTextEdit', () => {
	const cases: Array<[string, string]> = [
		['hello', 'hello\nworld'],
		['hello\nworld', 'hello\nworld!'],
		['a\nb\nc', 'a\nx\nb\nc'],
		['a\nb\nc\n', 'a\nc\n'],
		['a\nb\nc', 'a\nb'],
		['a\nb\nc', 'a\nx\nc'],
		['', 'new note'],
		['old note', ''],
		['line1\nline2\n', 'line1\nline2\nline3\n'],
		['line1\nline2', 'line1\nline2\n'],
		['line1\nline2\n', 'line1\nline2'],
		['line1\n', 'line1\nline2'],
		['α β\nγ', 'α β\nδ\nγ'],
		['one line', 'completely different line'],
		['a\n\nb', 'a\nb'],
		['a\nb', 'a\n\nb'],
		['first\nlast', 'first\ninserted\nlast'],
		['first\nlast\n', 'first\ninserted\nlast\n'],
	];

	it.each(cases)('produces an edit that reproduces the new text (case %#)', (oldText, newText) => {
		const edit = computeTextEdit(oldText, newText);
		expect(edit).not.toBeNull();
		expect(applyTextEdit(oldText, edit!)).toBe(newText);
	});

	it('returns null when nothing changed', () => {
		expect(computeTextEdit('same\ntext', 'same\ntext')).toBeNull();
	});

	it('only replaces the changed line for a small edit in the middle of a note', () => {
		const oldText = ['# Title', '', 'Alpha', 'Beta', 'Gamma', 'Delta'].join('\n');
		const newText = ['# Title', '', 'Alpha', 'Beta changed', 'Gamma', 'Delta'].join('\n');
		const edit = computeTextEdit(oldText, newText);

		expect(edit).toEqual({
			from: { line: 3, ch: 0 },
			to: { line: 4, ch: 0 },
			insert: 'Beta changed\n',
		});
	});

	it('inserts new lines without touching surrounding lines', () => {
		const oldText = ['first', 'last'].join('\n');
		const newText = ['first', 'inserted', 'last'].join('\n');
		const edit = computeTextEdit(oldText, newText);

		expect(edit).toEqual({
			from: { line: 1, ch: 0 },
			to: { line: 1, ch: 0 },
			insert: 'inserted\n',
		});
	});

	it('replaces the whole document when a regional edit cannot express the change', () => {
		const edit = computeTextEdit('hello\n', 'hello');
		expect(edit).not.toBeNull();
		expect(applyTextEdit('hello\n', edit!)).toBe('hello');
	});

	it('positionToOffset handles lines and columns', () => {
		const text = 'abc\ndef\nghi';
		expect(positionToOffset(text, { line: 0, ch: 0 })).toBe(0);
		expect(positionToOffset(text, { line: 1, ch: 0 })).toBe(4);
		expect(positionToOffset(text, { line: 2, ch: 2 })).toBe(10);
	});
});

describe('diffLines', () => {
	function reconstructOld(lines: ReturnType<typeof diffLines>): string {
		return lines
			.filter((line) => line.op !== 'add')
			.map((line) => line.text)
			.join('\n');
	}
	function reconstructNew(lines: ReturnType<typeof diffLines>): string {
		return lines
			.filter((line) => line.op !== 'remove')
			.map((line) => line.text)
			.join('\n');
	}

	const pairs: Array<[string, string]> = [
		['a\nb\nc', 'a\nx\nb\nc'],
		['one\ntwo\nthree\nfour', 'one\n2\nthree\nfour\nfive'],
		['same\ntext', 'same\ntext'],
		['', 'new'],
		['old', ''],
		['a\nb\nc\nd\ne', 'a\nc\nd\nx\ne'],
		['x\ny\nx\ny', 'y\nx\ny\nx'],
	];

	it.each(pairs)('reconstructs both versions from the diff (case %#)', (oldText, newText) => {
		const lines = diffLines(oldText, newText);
		expect(reconstructOld(lines)).toBe(oldText);
		expect(reconstructNew(lines)).toBe(newText);
	});

	it('marks unchanged lines as equal and changed lines as add/remove', () => {
		const lines = diffLines('a\nb\nc', 'a\nB\nc');
		expect(lines).toEqual([
			{ op: 'equal', text: 'a' },
			{ op: 'remove', text: 'b' },
			{ op: 'add', text: 'B' },
			{ op: 'equal', text: 'c' },
		]);
	});

	it('returns all lines as equal for identical text', () => {
		expect(diffLines('a\nb', 'a\nb')).toEqual([
			{ op: 'equal', text: 'a' },
			{ op: 'equal', text: 'b' },
		]);
	});
});
