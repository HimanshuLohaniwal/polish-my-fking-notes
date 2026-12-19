import { describe, expect, it } from 'vitest';
import { splitSelectionWhitespace, wrapPolishedSelection } from '../src/core/selection';

describe('splitSelectionWhitespace', () => {
	it('splits leading and trailing whitespace from the selected text', () => {
		expect(splitSelectionWhitespace('  rough notes\n\n')).toEqual({
			leadingWhitespace: '  ',
			core: 'rough notes',
			trailingWhitespace: '\n\n',
		});
	});

	it('keeps whitespace-only selections empty', () => {
		const parts = splitSelectionWhitespace(' \n\t ');
		expect(parts.core).toBe('');
		expect(parts.leadingWhitespace + parts.trailingWhitespace).toBe(' \n\t ');
	});

	it('leaves text without surrounding whitespace unchanged', () => {
		expect(splitSelectionWhitespace('note')).toEqual({ leadingWhitespace: '', core: 'note', trailingWhitespace: '' });
	});
});

describe('wrapPolishedSelection', () => {
	it('puts the polished passage back with its original surrounding whitespace', () => {
		const parts = splitSelectionWhitespace('\n  rough notes\n\n');
		expect(wrapPolishedSelection(parts, '## Notes\n\n- Polished.\n')).toBe('\n  ## Notes\n\n- Polished.\n\n');
	});

	it('does not add a trailing newline when the selection had none', () => {
		const parts = splitSelectionWhitespace('rough notes');
		expect(wrapPolishedSelection(parts, '- Polished.\n')).toBe('- Polished.');
	});
});
