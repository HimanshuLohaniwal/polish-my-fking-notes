import { describe, expect, it } from 'vitest';
import { PolishCancelledError, PolishError } from '../src/core/errors';
import { chunkCacheKey, maxOutputTokensFor, polishContent, type ChunkCache, type PolishProgress } from '../src/core/polisher';
import {
	buildSystemPrompt,
	DEFAULT_SYSTEM_PROMPT,
	NOTE_CONTEXT,
	SECTION_CONTEXT,
	SELECTION_CONTEXT,
	type ChatMessage,
} from '../src/core/prompt';
import { createEmptyState, createSectionCache, isAlreadyPolished, markPolished } from '../src/core/state';

function extractBody(userContent: string): string {
	const noteMarker = 'Note body (Markdown):\n\n';
	const noteIndex = userContent.indexOf(noteMarker);
	if (noteIndex >= 0) {
		return userContent.slice(noteIndex + noteMarker.length);
	}
	const partMarker = 'Part of a note (Markdown):\n\n';
	const partIndex = userContent.indexOf(partMarker);
	if (partIndex >= 0) {
		return userContent.slice(partIndex + partMarker.length);
	}
	throw new Error(`Unexpected user message: ${userContent.slice(0, 60)}`);
}

function memoryCache(): ChunkCache & { data: Map<string, string> } {
	const data = new Map<string, string>();
	return {
		data,
		get: (key) => data.get(key),
		set: (key, value) => {
			data.set(key, value);
		},
	};
}

function words(prefix: string, count: number): string {
	return Array.from({ length: count }, (_value, index) => `${prefix}${index}`).join(' ');
}

const THREE_SECTION_NOTE = [
	'# Big note',
	'',
	'## Alpha',
	'',
	words('alpha', 150),
	'',
	'## Beta',
	'',
	words('beta', 150),
	'',
	'## Gamma',
	'',
	words('gamma', 150),
	'',
].join('\n');

describe('buildSystemPrompt', () => {
	it('wraps the academic-notes instructions with mode-specific context', () => {
		const notePrompt = buildSystemPrompt(DEFAULT_SYSTEM_PROMPT, 'note');
		expect(notePrompt).toContain('# ROLE: Academic Note Architect & Obsidian Markdown Editor');
		expect(notePrompt).toContain('@@PN0@@');
		expect(notePrompt).toContain('Return ONLY the fully formatted Markdown document.');
		expect(notePrompt).toContain(NOTE_CONTEXT);
		expect(notePrompt).not.toContain(SECTION_CONTEXT);

		const sectionPrompt = buildSystemPrompt(DEFAULT_SYSTEM_PROMPT, 'section');
		expect(sectionPrompt).toContain(SECTION_CONTEXT);
		expect(sectionPrompt).not.toContain(NOTE_CONTEXT);

		const selectionPrompt = buildSystemPrompt(DEFAULT_SYSTEM_PROMPT, 'selection');
		expect(selectionPrompt).toContain(SELECTION_CONTEXT);
		expect(selectionPrompt).not.toContain(NOTE_CONTEXT);
		expect(selectionPrompt).not.toContain(SECTION_CONTEXT);
	});
});

describe('maxOutputTokensFor', () => {
	it('scales with section length and never exceeds the caps', () => {
		expect(maxOutputTokensFor(10, false)).toBe(160);
		expect(maxOutputTokensFor(100, false)).toBe(320);
		expect(maxOutputTokensFor(1000, false)).toBe(900);
		expect(maxOutputTokensFor(1000, true)).toBe(1400);
	});
});

describe('chunkCacheKey', () => {
	it('depends on mode, signature and (only for whole notes) the title', () => {
		const base = chunkCacheKey('section', 'Note A', 'some text', 'sig');
		expect(chunkCacheKey('section', 'Note B', 'some text', 'sig')).toBe(base);
		expect(chunkCacheKey('section', 'Note A', 'some text', 'other')).not.toBe(base);
		expect(chunkCacheKey('note', 'Note A', 'some text', 'sig')).not.toBe(base);
		expect(chunkCacheKey('note', 'Note A', 'some text', 'sig')).not.toBe(chunkCacheKey('note', 'Note B', 'some text', 'sig'));
	});
});

describe('polishContent', () => {
	it('polishes a short note in one whole-note request and keeps frontmatter and protected snippets', async () => {
		const note = [
			'---',
			'title: Rough draft',
			'---',
			'# Rough draft',
			'',
			'some rough text with [[Link]] and `code` and https://example.com #tag.',
			'',
		].join('\n');
		const calls: Array<{ messages: ChatMessage[]; maxTokens: number }> = [];
		const cache = memoryCache();
		const callModel = async (messages: ChatMessage[], maxTokens: number): Promise<string> => {
			calls.push({ messages, maxTokens });
			const body = extractBody(messages[1]?.content ?? '');
			return '```markdown\n' + body.replace('some rough text', '## Notes\n\n- Polished text') + '\n```';
		};
		const options = {
			title: 'Rough draft',
			systemPrompt: DEFAULT_SYSTEM_PROMPT,
			signature: 'sig',
			cache,
			callModel,
		};

		const first = await polishContent(note, options);

		expect(calls).toHaveLength(1);
		const systemPrompt = calls[0]?.messages[0]?.content ?? '';
		expect(systemPrompt).toContain('Academic Note Architect');
		expect(systemPrompt).toContain(NOTE_CONTEXT);
		expect(systemPrompt).not.toContain(SECTION_CONTEXT);
		expect(calls[0]?.messages[1]?.content).toContain('Note title: Rough draft');
		// Protected snippets never reach the model.
		expect(calls[0]?.messages[1]?.content).not.toContain('[[Link]]');
		expect(calls[0]?.messages[1]?.content).not.toContain('example.com');

		expect(first.changed).toBe(true);
		expect(first.totalChunks).toBe(1);
		expect(first.sentChunks).toBe(1);
		expect(first.cachedChunks).toBe(0);
		expect(first.polishedChunks).toBe(1);
		expect(first.failures).toEqual([]);
		expect(first.content.startsWith('---\ntitle: Rough draft\n---\n\n')).toBe(true);
		expect(first.content).toContain('## Notes');
		expect(first.content).toContain('- Polished text with [[Link]] and `code` and https://example.com #tag.');
		expect(first.content).not.toContain('@@PN');
		expect(cache.data.size).toBeGreaterThanOrEqual(1);

		// Running again on the same content is served from the cache without any model call.
		const second = await polishContent(note, options);
		expect(calls).toHaveLength(1);
		expect(second.sentChunks).toBe(0);
		expect(second.cachedChunks).toBe(1);
		expect(second.content).toBe(first.content);
	});

	it('polishes long notes section by section and only sends the edited section again', async () => {
		const state = createEmptyState();
		const cache = createSectionCache(state, 'big.md');
		const sentBodies: string[] = [];
		const callModel = async (messages: ChatMessage[]): Promise<string> => {
			const body = extractBody(messages[1]?.content ?? '');
			sentBodies.push(body);
			return `${body}\n\n_Reviewed._`;
		};
		const options = {
			title: 'Big note',
			systemPrompt: DEFAULT_SYSTEM_PROMPT,
			signature: 'sig',
			cache,
			callModel,
		};

		const first = await polishContent(THREE_SECTION_NOTE, options);

		expect(first.totalChunks).toBe(3);
		expect(first.sentChunks).toBe(3);
		expect(first.cachedChunks).toBe(0);
		expect(sentBodies).toHaveLength(3);
		expect(first.content.split('_Reviewed._').length - 1).toBe(3);
		expect(first.content).toContain('alpha0');
		expect(first.content).toContain('gamma149');

		// Apply the result, remember the note as polished, then edit one section.
		markPolished(state, 'big.md', first.content, 100);
		expect(isAlreadyPolished(state, 'big.md', first.content)).toBe(true);
		const edited = first.content.replace('gamma0', 'gamma0edited');
		expect(isAlreadyPolished(state, 'big.md', edited)).toBe(false);

		sentBodies.length = 0;
		const second = await polishContent(edited, options);

		expect(second.totalChunks).toBe(3);
		expect(second.sentChunks).toBe(1);
		expect(second.cachedChunks).toBe(2);
		expect(sentBodies).toHaveLength(1);
		expect(sentBodies[0]).toContain('gamma0edited');
		expect(sentBodies[0]).not.toContain('alpha0');
		expect(sentBodies[0]).not.toContain('beta0');
		expect(second.content).toContain('alpha0');
		expect(second.content).toContain('beta0');
		expect(second.content).toContain('gamma0edited');
	});

	it('retries a section once when the model drops a protected snippet', async () => {
		let calls = 0;
		const result = await polishContent('Some rough text with [[Link]] in it.', {
			title: 'Retry',
			systemPrompt: DEFAULT_SYSTEM_PROMPT,
			signature: 'sig',
			callModel: async (messages) => {
				calls += 1;
				const body = extractBody(messages[1]?.content ?? '');
				if (calls === 1) {
					return 'Dropped the link completely.';
				}
				return `- Improved: ${body.replace('rough', 'clear')}`;
			},
		});

		expect(calls).toBe(2);
		expect(result.failedChunks).toBe(0);
		expect(result.failures).toEqual([]);
		expect(result.content).toBe('- Improved: Some clear text with [[Link]] in it.\n');
	});

	it('leaves a section unchanged after two failed attempts and still applies the good sections', async () => {
		const note = [
			'# Two parts',
			'',
			'## First',
			'',
			words('first', 150),
			'See [[Link]].',
			'',
			'## Second',
			'',
			words('second', 150),
			'',
		].join('\n');
		const attempts: string[] = [];
		const cache = memoryCache();
		const result = await polishContent(note, {
			title: 'Two parts',
			systemPrompt: DEFAULT_SYSTEM_PROMPT,
			signature: 'sig',
			cache,
			callModel: async (messages) => {
				const body = extractBody(messages[1]?.content ?? '');
				attempts.push(body);
				if (body.includes('@@PN')) {
					return 'Rewrite that drops the link.';
				}
				return `${body} refined`;
			},
		});

		expect(attempts).toHaveLength(3);
		expect(result.totalChunks).toBe(2);
		expect(result.sentChunks).toBe(2);
		expect(result.cachedChunks).toBe(0);
		expect(result.failedChunks).toBe(1);
		expect(result.failures).toEqual(['Section 1: the model dropped 1 protected snippet.']);
		expect(result.changed).toBe(true);
		expect(result.content).toContain('See [[Link]].');
		expect(result.content).toContain('refined');
		expect(result.content).not.toContain('@@PN');
	});

	it('throws PolishError when every section fails', async () => {
		const note = ['## One', '', words('one', 150), '', '## Two', '', words('two', 150)].join('\n');
		let calls = 0;
		const promise = polishContent(note, {
			title: 'All fail',
			systemPrompt: DEFAULT_SYSTEM_PROMPT,
			signature: 'sig',
			callModel: async () => {
				calls += 1;
				return '   ';
			},
		});

		await expect(promise).rejects.toBeInstanceOf(PolishError);
		await expect(promise).rejects.toThrow(/Could not polish the note/);
		expect(calls).toBe(4);
	});

	it('stops before the first request when the run is already stale', async () => {
		let calls = 0;
		const promise = polishContent('Some rough text to polish.', {
			title: 'Stale',
			systemPrompt: DEFAULT_SYSTEM_PROMPT,
			signature: 'sig',
			isStale: () => true,
			callModel: async () => {
				calls += 1;
				return 'unused';
			},
		});

		await expect(promise).rejects.toBeInstanceOf(PolishCancelledError);
		expect(calls).toBe(0);
	});

	it('stops between sections when the note changes during the run', async () => {
		let stale = false;
		let calls = 0;
		const promise = polishContent(THREE_SECTION_NOTE, {
			title: 'Big note',
			systemPrompt: DEFAULT_SYSTEM_PROMPT,
			signature: 'sig',
			isStale: () => stale,
			onProgress: (progress: PolishProgress) => {
				if (progress.done === 1) {
					stale = true;
				}
			},
			callModel: async (messages) => {
				calls += 1;
				return extractBody(messages[1]?.content ?? '');
			},
		});

		await expect(promise).rejects.toBeInstanceOf(PolishCancelledError);
		expect(calls).toBe(1);
	});

	it('drops the result if the note changes while the model is answering', async () => {
		let stale = false;
		const cache = memoryCache();
		const promise = polishContent('Some rough text to polish.', {
			title: 'Stale',
			systemPrompt: DEFAULT_SYSTEM_PROMPT,
			signature: 'sig',
			cache,
			isStale: () => stale,
			callModel: async (messages) => {
				stale = true;
				return extractBody(messages[1]?.content ?? '');
			},
		});

		await expect(promise).rejects.toBeInstanceOf(PolishCancelledError);
		expect(cache.data.size).toBe(0);
	});

	it('reports no change when the model returns the same text', async () => {
		const note = '# Stable note\n\nThis note is already formatted well.\n';
		let calls = 0;
		const result = await polishContent(note, {
			title: 'Stable note',
			systemPrompt: DEFAULT_SYSTEM_PROMPT,
			signature: 'sig',
			callModel: async (messages) => {
				calls += 1;
				return extractBody(messages[1]?.content ?? '');
			},
		});

		expect(calls).toBe(1);
		expect(result.changed).toBe(false);
		expect(result.content).toBe(note);
		expect(result.sentChunks).toBe(1);
		expect(result.polishedChunks).toBe(0);
		expect(result.failures).toEqual([]);
	});

	it('polishes a selected passage in selection mode and keeps protected snippets', async () => {
		const calls: ChatMessage[][] = [];
		const result = await polishContent('rough text with [[Link]] and `code`', {
			title: 'Ignored title',
			selection: true,
			systemPrompt: DEFAULT_SYSTEM_PROMPT,
			signature: 'sig',
			callModel: async (messages) => {
				calls.push(messages);
				const marker = 'Selected passage (Markdown):\n\n';
				const content = messages[1]?.content ?? '';
				const body = content.slice(content.indexOf(marker) + marker.length);
				return `- Polished: ${body.replace('rough', 'clear')}`;
			},
		});

		expect(calls).toHaveLength(1);
		expect(calls[0]?.[0]?.content).toContain(SELECTION_CONTEXT);
		expect(calls[0]?.[0]?.content).not.toContain(NOTE_CONTEXT);
		expect(calls[0]?.[1]?.content).toMatch(/^Selected passage \(Markdown\):\n\n/);
		expect(calls[0]?.[1]?.content).not.toContain('Ignored title');
		// Protected snippets never reach the model.
		expect(calls[0]?.[1]?.content).not.toContain('[[Link]]');
		expect(calls[0]?.[1]?.content).not.toContain('`code`');
		expect(result.changed).toBe(true);
		expect(result.failures).toEqual([]);
		expect(result.content).toBe('- Polished: clear text with [[Link]] and `code`\n');
	});

	it('uses section context when a long selection is split into parts', async () => {
		const systems: string[] = [];
		const longSelection = `${words('first', 150)}\n\n## Next idea\n\n${words('second', 150)}`;
		const result = await polishContent(longSelection, {
			title: 'Long selection',
			selection: true,
			systemPrompt: DEFAULT_SYSTEM_PROMPT,
			signature: 'sig',
			callModel: async (messages) => {
				systems.push(messages[0]?.content ?? '');
				return extractBody(messages[1]?.content ?? '');
			},
		});

		expect(result.totalChunks).toBe(2);
		expect(result.sentChunks).toBe(2);
		expect(systems).toHaveLength(2);
		for (const system of systems) {
			expect(system).toContain(SECTION_CONTEXT);
			expect(system).not.toContain(SELECTION_CONTEXT);
		}
	});

	it('reports a selection failure clearly when the model returns nothing useful', async () => {
		const promise = polishContent('Some rough text', {
			title: 'Selection',
			selection: true,
			systemPrompt: DEFAULT_SYSTEM_PROMPT,
			signature: 'sig',
			callModel: async () => '   ',
		});

		await expect(promise).rejects.toBeInstanceOf(PolishError);
		await expect(promise).rejects.toThrow(/Could not polish the selection/);
	});
});
