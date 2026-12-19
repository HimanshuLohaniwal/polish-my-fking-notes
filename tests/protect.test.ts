import { describe, expect, it } from 'vitest';
import { protectMarkdown, restoreMarkdown, tokenFor } from '../src/core/protect';

describe('protectMarkdown', () => {
	it('protects fenced code blocks verbatim, including backticks and markup inside', () => {
		const input = ['before', '```ts', 'const a = 1; // keep *this* and [[that]]', '```', 'after'].join('\n');
		const { text, originals } = protectMarkdown(input);

		expect(text).toBe(`before\n${tokenFor(0)}\nafter`);
		expect(originals[0]).toBe('```ts\nconst a = 1; // keep *this* and [[that]]\n```');
	});

	it('protects tilde fences and unclosed fences through the end of the note', () => {
		const input = '~~~\ncode\n~~~\ntext\n```js\nconst x = 1;';
		const { text, originals } = protectMarkdown(input);

		expect(text).toBe(`${tokenFor(0)}\ntext\n${tokenFor(1)}`);
		expect(originals[0]).toBe('~~~\ncode\n~~~');
		expect(originals[1]).toBe('```js\nconst x = 1;');
	});

	it('protects multi-line math and multi-line Obsidian comments', () => {
		const input = ['before', '$$', 'a^2 + b^2 = c^2', '$$', 'middle', '%%', 'hidden', '%%', 'after'].join('\n');
		const { text, originals } = protectMarkdown(input);

		expect(text).toBe(`before\n${tokenFor(0)}\nmiddle\n${tokenFor(1)}\nafter`);
		expect(originals).toEqual(['$$\na^2 + b^2 = c^2\n$$', '%%\nhidden\n%%']);
	});

	it('protects inline code, wikilinks, embeds, links, URLs, tags, math and block ids', () => {
		const input =
			'Run `npm run build` on [[My Note|alias]] and ![[image.png]], read [docs](https://example.com/x) or https://example.org #project/sub, note $x^2$ and ^block-1';
		const { text, originals } = protectMarkdown(input);

		for (const original of originals) {
			expect(text).not.toContain(original);
		}
		expect(text).not.toContain('example.com');
		expect(text).not.toContain('#project');
		expect(originals).toContain('`npm run build`');
		expect(originals).toContain('[[My Note|alias]]');
		expect(originals).toContain('![[image.png]]');
		expect(originals).toContain('[docs](https://example.com/x)');
		expect(originals).toContain('https://example.org');
		expect(originals).toContain('#project/sub');
		expect(originals).toContain('$x^2$');
		expect(originals).toContain('^block-1');

		const restored = restoreMarkdown(text, originals);
		expect(restored.text).toBe(input);
		expect(restored.missing).toEqual([]);
		expect(restored.unexpected).toEqual([]);
	});

	it('protects thematic breaks so horizontal rules are kept as they are', () => {
		const input = 'above\n---\nbelow\n***\n___\nend';
		const { text, originals } = protectMarkdown(input);

		expect(text).toBe(`above\n${tokenFor(0)}\nbelow\n${tokenFor(1)}\n${tokenFor(2)}\nend`);
		expect(originals).toEqual(['---', '***', '___']);
	});

	it('does not treat headings, word-internal hashes or plain text as protected snippets', () => {
		const input = ['# Heading', '## Subheading', 'I write C# code', 'That is 100% fine', 'A plain paragraph.'].join('\n');
		const { text, originals } = protectMarkdown(input);

		expect(originals).toEqual([]);
		expect(text).toBe(input);
	});

	it('keeps each placeholder on its line when protected snippets are repeated', () => {
		const input = 'See [[A]] and [[A]] again.\n```\ncode\n```\nAlso [[A]].';
		const { text, originals } = protectMarkdown(input);

		expect(originals).toHaveLength(4);
		expect(text).not.toContain('[[');
		expect(restoreMarkdown(text, originals).text).toBe(input);
	});
});

describe('restoreMarkdown', () => {
	it('reports snippets the model dropped and placeholders it invented', () => {
		const { originals } = protectMarkdown('see [[A]] and [[B]]');
		const result = restoreMarkdown(`nothing ${tokenFor(0)} ${tokenFor(9)}`, originals);

		expect(result.missing).toEqual([1]);
		expect(result.unexpected).toEqual([tokenFor(9)]);
	});

	it('restores duplicated tokens so duplicated content stays intact', () => {
		const { originals } = protectMarkdown('a [[Link]] b');
		const result = restoreMarkdown(`${tokenFor(0)} and ${tokenFor(0)}`, originals);

		expect(result.text).toBe('[[Link]] and [[Link]]');
		expect(result.missing).toEqual([]);
	});
});
