import { describe, expect, it } from 'vitest';
import { chunkBody, countWords, MAX_CHUNK_WORDS, splitIntoBlocks } from '../src/core/chunks';

function sentence(words: number, prefix: string): string {
	return Array.from({ length: words }, (_value, index) => `${prefix}${index}`).join(' ');
}

describe('splitIntoBlocks', () => {
	it('starts a new block at every Markdown heading', () => {
		const body = ['# Title', '', 'Intro text.', '', '## Section A', '', 'Body A.', '', '### Sub A1', '', 'Body A1.'].join('\n');
		expect(splitIntoBlocks(body)).toEqual(['# Title\n\nIntro text.', '## Section A\n\nBody A.', '### Sub A1\n\nBody A1.']);
	});

	it('ignores headings inside fenced code blocks, math blocks and Obsidian comments', () => {
		const body = [
			'# Title',
			'',
			'```markdown',
			'# Not a heading',
			'## Also not a heading',
			'```',
			'',
			'$$',
			'# Not a heading either',
			'$$',
			'',
			'%%',
			'# Hidden heading',
			'%%',
			'',
			'## Real section',
			'',
			'Text.',
		].join('\n');
		const blocks = splitIntoBlocks(body);

		expect(blocks).toHaveLength(2);
		expect(blocks[0]).toContain('# Not a heading');
		expect(blocks[1]).toMatch(/^## Real section/);
		expect(chunkBody(body).flatMap((chunk) => [chunk.text]).join('\n\n')).not.toContain('@@');
	});
});

describe('chunkBody', () => {
	it('returns no chunks for an empty or whitespace-only body', () => {
		expect(chunkBody('')).toEqual([]);
		expect(chunkBody('   \n\n\t')).toEqual([]);
	});

	it('keeps a short note as a single chunk', () => {
		const body = '# Title\n\n## Section\n\nA short note with only a few words.';
		const chunks = chunkBody(body);

		expect(chunks).toHaveLength(1);
		expect(chunks[0]?.text).toBe(body);
		expect(chunks[0]?.words).toBe(countWords(body));
	});

	it('packs small sections together up to the word limit', () => {
		const body = ['## A', '', sentence(30, 'a'), '', '## B', '', sentence(30, 'b'), '', '## C', '', sentence(30, 'c')].join('\n');
		const chunks = chunkBody(body, 70);

		expect(chunks).toHaveLength(2);
		expect(chunks[0]?.text).toContain('## A');
		expect(chunks[0]?.text).toContain('## B');
		expect(chunks[0]?.text).not.toContain('## C');
		expect(chunks[1]?.text).toMatch(/^## C/);
		for (const chunk of chunks) {
			expect(chunk.words).toBeLessThanOrEqual(70);
		}
	});

	it('never puts more than the default maximum words in a chunk', () => {
		const body = Array.from({ length: 12 }, (_value, index) => `## Section ${index}\n\n${sentence(90, `s${index}w`)}`).join('\n\n');
		const chunks = chunkBody(body);

		expect(chunks.length).toBeGreaterThan(1);
		for (const chunk of chunks) {
			expect(chunk.words).toBeLessThanOrEqual(MAX_CHUNK_WORDS);
		}
		// Nothing is lost: every section marker word appears exactly once in the chunks.
		const allWords = chunks.flatMap((chunk) => chunk.text.split(/\s+/));
		for (let index = 0; index < 12; index += 1) {
			expect(allWords.filter((word) => word === `s${index}w0`)).toHaveLength(1);
			expect(allWords.filter((word) => word === `s${index}w89`)).toHaveLength(1);
		}
	});

	it('splits an oversized section at paragraph boundaries', () => {
		const body = ['## Big', '', sentence(80, 'p1w'), '', sentence(80, 'p2w'), '', sentence(80, 'p3w')].join('\n');
		const chunks = chunkBody(body, 100);

		expect(chunks).toHaveLength(3);
		expect(chunks[0]?.text).toMatch(/^## Big/);
		expect(chunks[0]?.text).toContain('p1w0');
		expect(chunks[1]?.text).toContain('p2w0');
		expect(chunks[2]?.text).toContain('p3w0');
	});

	it('splits a very long single-line paragraph at sentence boundaries', () => {
		const line = Array.from({ length: 6 }, (_value, index) => `Sentence ${index} ${sentence(18, `w${index}n`)}.`).join(' ');
		const chunks = chunkBody(line, 60);

		expect(chunks.length).toBeGreaterThan(1);
		for (const chunk of chunks) {
			expect(chunk.words).toBeLessThanOrEqual(60);
			expect(chunk.text.endsWith('.')).toBe(true);
		}
		expect(chunks.map((chunk) => chunk.text).join(' ')).toBe(line);
	});

	it('never splits inside a fenced code block', () => {
		const code = ['```cpp', '#include <iostream>', 'int main() {', '    // many words inside code do not count much', '    return 0;', '}', '```'].join('\n');
		const body = ['## Code', '', sentence(60, 'intro'), '', code, '', sentence(60, 'outro')].join('\n');
		const chunks = chunkBody(body, 80);
		const containingFence = chunks.filter((chunk) => chunk.text.includes('```cpp') || chunk.text.includes('```'));

		expect(containingFence).toHaveLength(1);
		expect(containingFence[0]?.text).toContain('#include <iostream>');
		expect(containingFence[0]?.text).toContain('return 0;');
		expect(containingFence[0]?.text.split('```').length - 1).toBe(2);
	});
});
