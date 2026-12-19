import { hashText } from './hash';
import type { ChunkCache } from './polisher';

/**
 * Format of the persisted plugin state. Bump when the shape changes so old
 * state is discarded safely.
 */
export const STATE_VERSION = 1;

/** Notes that keep their "last polished" hash (cheap, one string each). */
export const MAX_TRACKED_NOTES = 200;
/** Notes that also keep cached section output. */
export const MAX_CACHED_NOTES = 50;
/** Cached section entries kept per note (least recently used are dropped). */
export const MAX_SECTIONS_PER_NOTE = 80;
/** Do not cache a single section larger than this many characters. */
export const MAX_SECTION_CHARS = 12_000;
/** Global budget for all cached section text, in characters. */
export const MAX_TOTAL_CACHE_CHARS = 1_500_000;

export interface NotePolishRecord {
	/** Hash of the note content right after the last completed polish. */
	polishedHash: string;
	/** Cached model output keyed by chunk cache key. */
	sections: Record<string, string>;
	updatedAt: number;
}

export interface PolishState {
	version: number;
	notes: Record<string, NotePolishRecord>;
}

export function createEmptyState(): PolishState {
	return { version: STATE_VERSION, notes: {} };
}

/**
 * Validates state loaded from data.json. Anything malformed is dropped so a
 * corrupt or hand-edited file can never crash the plugin.
 */
export function parseState(raw: unknown): PolishState {
	const state = createEmptyState();
	if (!raw || typeof raw !== 'object') {
		return state;
	}
	const source = raw as { version?: unknown; notes?: unknown };
	if (source.version !== STATE_VERSION || !source.notes || typeof source.notes !== 'object') {
		return state;
	}

	for (const [notePath, value] of Object.entries(source.notes as Record<string, unknown>)) {
		if (!value || typeof value !== 'object') {
			continue;
		}
		const record = value as { polishedHash?: unknown; sections?: unknown; updatedAt?: unknown };
		const sections: Record<string, string> = {};
		if (record.sections && typeof record.sections === 'object') {
			for (const [key, text] of Object.entries(record.sections as Record<string, unknown>)) {
				if (typeof text === 'string' && text.length > 0 && text.length <= MAX_SECTION_CHARS) {
					sections[key] = text;
				}
			}
		}
		state.notes[notePath] = {
			polishedHash: typeof record.polishedHash === 'string' ? record.polishedHash : '',
			sections,
			updatedAt: typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) ? record.updatedAt : 0,
		};
	}
	return state;
}

/**
 * Hash of note content, ignoring CRLF/LF differences. Used to tell whether a
 * note has been edited since the last polish.
 */
export function contentHash(content: string): string {
	return hashText(content.replace(/\r\n/g, '\n'));
}

export function isAlreadyPolished(state: PolishState, notePath: string, content: string): boolean {
	const record = state.notes[notePath];
	return record !== undefined && record.polishedHash.length > 0 && record.polishedHash === contentHash(content);
}

function ensureRecord(state: PolishState, notePath: string): NotePolishRecord {
	let record = state.notes[notePath];
	if (!record) {
		record = { polishedHash: '', sections: {}, updatedAt: 0 };
		state.notes[notePath] = record;
	}
	return record;
}

/**
 * Section cache view for one note. Cached entries are keyed by chunk content
 * (plus model/prompt signature), so only sections that were actually edited
 * need a new model call.
 */
export function createSectionCache(state: PolishState, notePath: string, now = Date.now()): ChunkCache {
	const record = ensureRecord(state, notePath);
	return {
		get(key: string): string | undefined {
			const value = record.sections[key];
			if (value !== undefined) {
				// Refresh insertion order so the LRU prune keeps recently used entries.
				delete record.sections[key];
				record.sections[key] = value;
			}
			return value;
		},
		set(key: string, text: string): void {
			if (text.length === 0 || text.length > MAX_SECTION_CHARS) {
				return;
			}
			delete record.sections[key];
			record.sections[key] = text;
			record.updatedAt = now;
			const keys = Object.keys(record.sections);
			while (keys.length > MAX_SECTIONS_PER_NOTE) {
				const oldest = keys.shift();
				if (oldest !== undefined) {
					delete record.sections[oldest];
				}
			}
		},
	};
}

/**
 * Remembers that `content` is the polished version of `notePath`, so
 * automatic polishing skips the note until it is edited again.
 */
export function markPolished(state: PolishState, notePath: string, content: string, now = Date.now()): void {
	const record = ensureRecord(state, notePath);
	record.polishedHash = contentHash(content);
	record.updatedAt = now;
	pruneState(state);
}

/**
 * Keeps state bounded: the most recently polished notes keep their section
 * cache, older notes keep only the hash, and everything else is dropped.
 */
export function pruneState(state: PolishState): void {
	const entries = Object.entries(state.notes).sort((a, b) => b[1].updatedAt - a[1].updatedAt);
	let cachedChars = 0;
	let cachedNotes = 0;

	entries.forEach(([notePath, record], index) => {
		if (index >= MAX_TRACKED_NOTES) {
			delete state.notes[notePath];
			return;
		}
		const sectionCount = Object.keys(record.sections).length;
		if (sectionCount === 0) {
			return;
		}
		let size = 0;
		for (const text of Object.values(record.sections)) {
			size += text.length;
		}
		if (cachedNotes >= MAX_CACHED_NOTES || cachedChars + size > MAX_TOTAL_CACHE_CHARS) {
			record.sections = {};
			return;
		}
		cachedNotes += 1;
		cachedChars += size;
	});
}
