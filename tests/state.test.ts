import { describe, expect, it } from 'vitest';
import {
	contentHash,
	createEmptyState,
	createSectionCache,
	isAlreadyPolished,
	markPolished,
	MAX_CACHED_NOTES,
	MAX_SECTIONS_PER_NOTE,
	MAX_TRACKED_NOTES,
	parseState,
	pruneState,
	STATE_VERSION,
} from '../src/core/state';

describe('parseState', () => {
	it('returns an empty state for missing, outdated or malformed data', () => {
		expect(parseState(undefined)).toEqual(createEmptyState());
		expect(parseState('nonsense')).toEqual(createEmptyState());
		expect(parseState({ version: STATE_VERSION - 1, notes: {} })).toEqual(createEmptyState());
		expect(parseState({ version: STATE_VERSION, notes: [] })).toEqual(createEmptyState());
	});

	it('keeps valid notes and drops malformed records and oversized sections', () => {
		const state = parseState({
			version: STATE_VERSION,
			notes: {
				'a.md': { polishedHash: 'abc', sections: { k1: 'cached text', k2: 42, k3: 'x'.repeat(20_000) }, updatedAt: 100 },
				'b.md': { polishedHash: 123, sections: {} },
				'c.md': 'not an object',
			},
		});

		expect(Object.keys(state.notes).sort()).toEqual(['a.md', 'b.md']);
		expect(state.notes['a.md']?.polishedHash).toBe('abc');
		expect(state.notes['a.md']?.sections).toEqual({ k1: 'cached text' });
		expect(state.notes['b.md']).toEqual({ polishedHash: '', sections: {}, updatedAt: 0 });
	});
});

describe('isAlreadyPolished', () => {
	it('is true only while the note matches the last polished content', () => {
		const state = createEmptyState();
		expect(isAlreadyPolished(state, 'notes/a.md', 'hello')).toBe(false);

		markPolished(state, 'notes/a.md', 'hello\nworld', 10);
		expect(isAlreadyPolished(state, 'notes/a.md', 'hello\nworld')).toBe(true);
		// Line ending differences do not count as edits.
		expect(isAlreadyPolished(state, 'notes/a.md', 'hello\r\nworld')).toBe(true);
		// Real edits do.
		expect(isAlreadyPolished(state, 'notes/a.md', 'hello world')).toBe(false);
		// Other notes are tracked separately.
		expect(isAlreadyPolished(state, 'notes/b.md', 'hello')).toBe(false);
	});

	it('never treats an empty polishedHash as polished', () => {
		const state = createEmptyState();
		state.notes['a.md'] = { polishedHash: '', sections: {}, updatedAt: 1 };
		expect(isAlreadyPolished(state, 'a.md', '')).toBe(false);
	});

	it('contentHash normalizes CRLF so Windows line endings hash like LF', () => {
		expect(contentHash('a\r\nb')).toBe(contentHash('a\nb'));
	});
});

describe('createSectionCache', () => {
	it('stores and reads cached section output per note', () => {
		const state = createEmptyState();
		const cache = createSectionCache(state, 'a.md');
		cache.set('key1', '## Polished');

		expect(cache.get('key1')).toBe('## Polished');
		expect(createSectionCache(state, 'a.md').get('key1')).toBe('## Polished');
		expect(createSectionCache(state, 'b.md').get('key1')).toBeUndefined();
	});

	it('ignores empty or oversized entries', () => {
		const state = createEmptyState();
		const cache = createSectionCache(state, 'a.md');
		cache.set('empty', '');
		cache.set('huge', 'x'.repeat(20_000));

		expect(cache.get('empty')).toBeUndefined();
		expect(cache.get('huge')).toBeUndefined();
	});

	it('keeps only the most recently used sections per note', () => {
		const state = createEmptyState();
		const cache = createSectionCache(state, 'a.md');
		for (let index = 0; index < MAX_SECTIONS_PER_NOTE; index += 1) {
			cache.set(`k${index}`, `text ${index}`);
		}
		// Touch the oldest entry so it becomes the most recent, then add one more.
		expect(cache.get('k0')).toBe('text 0');
		cache.set('new', 'text new');

		expect(cache.get('k0')).toBe('text 0');
		expect(cache.get('k1')).toBeUndefined();
		expect(cache.get('new')).toBe('text new');
		expect(Object.keys(state.notes['a.md']?.sections ?? {})).toHaveLength(MAX_SECTIONS_PER_NOTE);
	});
});

describe('pruneState', () => {
	it('keeps hashes for recent notes, limits cached sections to the most recent notes, and drops very old notes', () => {
		const state = createEmptyState();
		for (let index = 0; index < MAX_TRACKED_NOTES + 5; index += 1) {
			const notePath = `note-${String(index).padStart(3, '0')}.md`;
			const cache = createSectionCache(state, notePath, index);
			cache.set(`key-${index}`, `cached section ${index}`);
			markPolished(state, notePath, `content ${index}`, index);
		}

		const noteCount = Object.keys(state.notes).length;
		expect(noteCount).toBe(MAX_TRACKED_NOTES);
		// The five oldest notes were dropped entirely.
		expect(state.notes['note-000.md']).toBeUndefined();
		expect(state.notes['note-004.md']).toBeUndefined();

		const notesWithSections = Object.values(state.notes).filter((record) => Object.keys(record.sections).length > 0);
		expect(notesWithSections).toHaveLength(MAX_CACHED_NOTES);
		// Old notes keep their hash (so auto mode still skips them) but lose cached text.
		const oldButTracked = state.notes['note-005.md'];
		expect(oldButTracked?.polishedHash.length).toBeGreaterThan(0);
		expect(oldButTracked?.sections).toEqual({});
	});

	it('is safe to run repeatedly', () => {
		const state = createEmptyState();
		markPolished(state, 'a.md', 'one', 1);
		pruneState(state);
		pruneState(state);
		expect(state.notes['a.md']?.polishedHash.length).toBeGreaterThan(0);
	});
});
