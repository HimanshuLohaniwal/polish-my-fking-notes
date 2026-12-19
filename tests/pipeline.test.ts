import { describe, expect, it } from 'vitest';
import {
	assemblePolishedNote,
	buildUserMessage,
	countWords,
	isPolishDisabled,
	PolishError,
	prepareNote,
	splitFrontmatter,
} from '../src/core/pipeline';
import { stripOuterCodeFence } from '../src/core/prompt';

const SAMPLE_NOTE = [
	'---',
	'title: Wifi issues',
	'tags:',
	'  - network',
	'---',
	'# Wifi issues',
	'',
	'It keeps dropping on the `laptop` and I tried [[Router Reset]].',
	'',
	'```bash',
	'ipconfig /all',
	'```',
	'',
	'See [docs](https://example.com) #network ^wifi-1',
	'',
].join('\n');

describe('splitFrontmatter', () => {
	it('splits YAML frontmatter from the body', () => {
		const note = '---\ntitle: Test\ntags: [a]\n---\n# Heading\nBody';
		const { frontmatter, body } = splitFrontmatter(note);

		expect(frontmatter).toBe('---\ntitle: Test\ntags: [a]\n---\n');
		expect(body).toBe('# Heading\nBody');
	});

	it('returns no frontmatter when the note does not start with one', () => {
		expect(splitFrontmatter('# Heading\nBody')).toEqual({ frontmatter: null, body: '# Heading\nBody' });
		expect(splitFrontmatter('intro\n---\nkey: value\n---\nend').frontmatter).toBeNull();
		expect(splitFrontmatter('---\n\nBody without closing fence').frontmatter).toBeNull();
	});

	it('normalizes CRLF line endings', () => {
		const { frontmatter, body } = splitFrontmatter('---\r\ntitle: Test\r\n---\r\nBody\r\ntext');
		expect(frontmatter).toBe('---\ntitle: Test\n---\n');
		expect(body).toBe('Body\ntext');
	});
});

describe('isPolishDisabled', () => {
	it('is true only when frontmatter sets polish to false, no or off', () => {
		expect(isPolishDisabled('---\npolish: false\n---\nBody')).toBe(true);
		expect(isPolishDisabled('---\npolish: off\n---\nBody')).toBe(true);
		expect(isPolishDisabled('---\ntitle: x\npolish: NO\n---\nBody')).toBe(true);
		expect(isPolishDisabled('---\npolish: true\n---\nBody')).toBe(false);
		expect(isPolishDisabled('Body mentions polish: false but has no frontmatter')).toBe(false);
		expect(isPolishDisabled('---\ntitle: polish: false\n---\nBody')).toBe(false);
	});
});

describe('countWords', () => {
	it('counts words including unicode and numbers', () => {
		expect(countWords('')).toBe(0);
		expect(countWords('one two three')).toBe(3);
		expect(countWords("It's 2026 — déjà vu, café.")).toBe(5);
	});
});

describe('prepareNote and buildUserMessage', () => {
	it('keeps frontmatter aside and protects snippets in the body', () => {
		const prepared = prepareNote(SAMPLE_NOTE, 'Wifi issues');

		expect(prepared.frontmatter).toBe('---\ntitle: Wifi issues\ntags:\n  - network\n---\n');
		expect(prepared.protectedBody).not.toContain('ipconfig');
		expect(prepared.protectedBody).not.toContain('[[Router Reset]]');
		expect(prepared.protectedBody).not.toContain('`laptop`');
		expect(prepared.protectedBody).not.toContain('example.com');
		expect(prepared.protectedBody).not.toContain('#network');
		expect(prepared.protectedBody).not.toContain('^wifi-1');
		expect(prepared.originals).toContain('[[Router Reset]]');

		const message = buildUserMessage(prepared);
		expect(message).toContain('Note title: Wifi issues');
		expect(message).toContain(prepared.protectedBody);
		expect(message).not.toContain('ipconfig');
	});
});

describe('assemblePolishedNote', () => {
	it('restores frontmatter and every protected snippet after a model rewrite', () => {
		const prepared = prepareNote(SAMPLE_NOTE, 'Wifi issues');
		const rewritten = prepared.protectedBody.replace('It keeps dropping', '- The connection keeps dropping');
		const modelOutput = '```markdown\n' + rewritten + '\n```';

		const result = assemblePolishedNote(prepared, modelOutput);

		expect(result.startsWith('---\ntitle: Wifi issues\ntags:\n  - network\n---\n\n# Wifi issues')).toBe(true);
		expect(result).toContain('- The connection keeps dropping on the `laptop` and I tried [[Router Reset]].');
		expect(result).toContain('```bash\nipconfig /all\n```');
		expect(result).toContain('See [docs](https://example.com) #network ^wifi-1');
		expect(result.endsWith('\n')).toBe(true);
		expect(result).not.toContain('@@PN');
	});

	it('handles notes without frontmatter and normalizes CRLF model output', () => {
		const prepared = prepareNote('rough text with [[Link]]', 'Note');
		const result = assemblePolishedNote(prepared, '## Title\r\n\r\n- rough text with @@PN0@@\r\n');

		expect(result).toBe('## Title\n\n- rough text with [[Link]]\n');
	});

	it('throws PolishError when the model drops a protected snippet', () => {
		const prepared = prepareNote(SAMPLE_NOTE, 'Wifi issues');

		expect(() => assemblePolishedNote(prepared, 'Totally clean rewrite without any tokens.')).toThrow(PolishError);
		expect(() => assemblePolishedNote(prepared, 'Totally clean rewrite without any tokens.')).toThrow(/dropped/);
	});

	it('throws PolishError when the model invents a placeholder', () => {
		const prepared = prepareNote('Simple note without protected snippets', 'Note');

		expect(() => assemblePolishedNote(prepared, 'Polished note @@PN7@@')).toThrow(/invented/);
	});

	it('throws PolishError when the model returns an empty note', () => {
		const prepared = prepareNote('Some text', 'Note');

		expect(() => assemblePolishedNote(prepared, '   \n```markdown\n```\n')).toThrow(/empty note/);
	});

	it('preserves a note that is only a code block', () => {
		const note = '```python\nprint("hello")\n```\n';
		const prepared = prepareNote(note, 'Script');
		const result = assemblePolishedNote(prepared, prepared.protectedBody);

		expect(result).toBe(note);
	});
});

describe('stripOuterCodeFence', () => {
	it('strips markdown code fences the model wraps around its answer', () => {
		expect(stripOuterCodeFence('```markdown\n# Title\n\nBody\n```')).toBe('# Title\n\nBody');
		expect(stripOuterCodeFence('```\n# Title\n```')).toBe('# Title');
		expect(stripOuterCodeFence('~~~md\n# Title\n~~~')).toBe('# Title');
	});

	it('leaves unfenced or partially fenced output alone', () => {
		expect(stripOuterCodeFence('# Title\n\nBody')).toBe('# Title\n\nBody');
		expect(stripOuterCodeFence('```js\ncode\n```\n\nAfter')).toBe('```js\ncode\n```\n\nAfter');
		expect(stripOuterCodeFence('single line')).toBe('single line');
	});
});
