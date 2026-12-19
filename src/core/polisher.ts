import { chunkBody } from './chunks';
import { PolishCancelledError, PolishError } from './errors';
import { hashText } from './hash';
import { splitFrontmatter } from './pipeline';
import { protectMarkdown, restoreMarkdown } from './protect';
import { buildSystemPrompt, stripOuterCodeFence, type ChatMessage, type PromptMode } from './prompt';

/**
 * Bump when prompts or the section pipeline change in a way that should
 * invalidate cached section output.
 */
export const CACHE_VERSION = 4;

export interface ChunkCache {
	get(key: string): string | undefined;
	set(key: string, text: string): void;
}

export interface PolishProgress {
	/** Number of chunks fully handled (cached or polished). */
	done: number;
	total: number;
	/** 0-based index of the chunk currently being handled. */
	current: number;
	cached: number;
}

export interface PolishOptions {
	title: string;
	/**
	 * True when the input is text selected by the user rather than a whole
	 * note or a fixed section of one. Uses the selection prompt context.
	 */
	selection?: boolean;
	/** User-editable base instructions (see DEFAULT_SYSTEM_PROMPT). */
	systemPrompt: string;
	/** Hash of prompt + model + temperature, used to namespace cache entries. */
	signature: string;
	/** Sends messages to the model. maxOutputTokens caps the generated tokens. */
	callModel: (messages: ChatMessage[], maxOutputTokens: number) => Promise<string>;
	cache?: ChunkCache;
	/** Returns true when the run should stop (note edited, cancelled, ...). */
	isStale?: () => boolean;
	onProgress?: (progress: PolishProgress) => void;
}

export interface PolishOutcome {
	/** Full new note content (frontmatter included). */
	content: string;
	changed: boolean;
	totalChunks: number;
	/** Chunks available from cache without calling the model. */
	cachedChunks: number;
	/** Chunks sent to the model (at least one request each). */
	sentChunks: number;
	/** Chunks whose output differs from their input. */
	polishedChunks: number;
	failedChunks: number;
	failures: string[];
}

export function chunkCacheKey(mode: PromptMode, title: string, chunkText: string, signature: string): string {
	return hashText([`v${CACHE_VERSION}`, mode, mode === 'note' ? title : '', signature, chunkText].join('\u0000'));
}

/**
 * Token budget for a chunk's output. Generous enough for extra headings and
 * bullets, capped so a looping 7B model cannot generate for many minutes.
 */
export function maxOutputTokensFor(words: number, single: boolean): number {
	const cap = single ? 1400 : 900;
	return Math.min(cap, Math.max(160, Math.ceil(words * 2.4) + 80));
}

function buildChunkMessages(protectedText: string, mode: PromptMode, title: string, systemPrompt: string): ChatMessage[] {
	const system = buildSystemPrompt(systemPrompt, mode);
	let user: string;
	if (mode === 'note') {
		user = `Note title: ${title}\n\nNote body (Markdown):\n\n${protectedText}`;
	} else if (mode === 'selection') {
		user = `Selected passage (Markdown):\n\n${protectedText}`;
	} else {
		user = `Part of a note (Markdown):\n\n${protectedText}`;
	}
	return [
		{ role: 'system', content: system },
		{ role: 'user', content: user },
	];
}

function describeTokenProblem(missingCount: number, unexpectedCount: number): string {
	const parts: string[] = [];
	if (missingCount > 0) {
		parts.push(`dropped ${missingCount} protected snippet${missingCount === 1 ? '' : 's'}`);
	}
	if (unexpectedCount > 0) {
		parts.push(`invented ${unexpectedCount} placeholder${unexpectedCount === 1 ? '' : 's'}`);
	}
	return `the model ${parts.join(' and ')}`;
}

function normaliseOriginal(content: string, frontmatter: string | null, body: string): string {
	const trimmed = body.trim();
	if (!trimmed) {
		return content;
	}
	return frontmatter ? `${frontmatter.trimEnd()}\n\n${trimmed}\n` : `${trimmed}\n`;
}

/**
 * Polishes a note section by section. Each chunk is sent separately with a
 * small token budget; unchanged chunks are reused from the cache, failed
 * chunks are retried once and then left untouched.
 */
export async function polishContent(content: string, options: PolishOptions): Promise<PolishOutcome> {
	const { frontmatter, body } = splitFrontmatter(content);
	const chunks = chunkBody(body);
	const total = chunks.length;

	if (total === 0) {
		return { content, changed: false, totalChunks: 0, cachedChunks: 0, sentChunks: 0, polishedChunks: 0, failedChunks: 0, failures: [] };
	}

	const single = total === 1;
	const singleMode: PromptMode = options.selection ? 'selection' : 'note';
	const mode: PromptMode = single ? singleMode : 'section';
	const basePrompt = options.systemPrompt.trim();
	const outputs: string[] = [];
	const failures: string[] = [];
	let cachedChunks = 0;
	let sentChunks = 0;
	let polishedChunks = 0;
	let failedChunks = 0;

	for (let index = 0; index < total; index += 1) {
		if (options.isStale?.()) {
			throw new PolishCancelledError('Polishing was cancelled.');
		}
		options.onProgress?.({ done: index, total, current: index, cached: cachedChunks });
		const chunk = chunks[index];
		if (!chunk) {
			continue;
		}
		const original = chunk.text.trim();
		const key = chunkCacheKey(mode, options.title, original, options.signature);
		let polished: string | null = options.cache?.get(key) ?? null;

		if (polished !== null) {
			cachedChunks += 1;
		} else {
			sentChunks += 1;
			const prepared = protectMarkdown(original);
			const messages = buildChunkMessages(prepared.text, mode, options.title, basePrompt);
			const maxTokens = maxOutputTokensFor(chunk.words, single);
			let lastError = 'the model returned unusable output';

			// One retry for guardrail failures; network/timeout errors propagate at once.
			for (let attempt = 0; attempt < 2 && polished === null; attempt += 1) {
				if (options.isStale?.()) {
					throw new PolishCancelledError('Polishing was cancelled.');
				}
				const raw = await options.callModel(messages, maxTokens);
				if (options.isStale?.()) {
					throw new PolishCancelledError('Polishing was cancelled.');
				}
				const cleaned = stripOuterCodeFence(raw.replace(/\r\n/g, '\n'));
				const restored = restoreMarkdown(cleaned, prepared.originals);
				if (restored.missing.length > 0 || restored.unexpected.length > 0) {
					lastError = describeTokenProblem(restored.missing.length, restored.unexpected.length);
					continue;
				}
				const text = restored.text.trim();
				if (text.length === 0) {
					lastError = 'the model returned an empty section';
					continue;
				}
				polished = text;
				options.cache?.set(key, text);
			}

			if (polished === null) {
				failedChunks += 1;
				const label = options.selection ? 'Passage' : 'Section';
				failures.push(`${label} ${index + 1}: ${lastError}.`);
				polished = original;
			}
		}

		// Also remember that this polished text is already done, so after the
		// edit is applied, unchanged sections are cache hits on the next run.
		options.cache?.set(chunkCacheKey(mode, options.title, polished, options.signature), polished);

		if (polished !== original) {
			polishedChunks += 1;
		}
		outputs.push(polished);
		options.onProgress?.({ done: index + 1, total, current: index, cached: cachedChunks });
	}

	if (options.isStale?.()) {
		throw new PolishCancelledError('Polishing was cancelled.');
	}
	if (failedChunks === total) {
		const target = options.selection ? 'selection' : 'note';
		throw new PolishError(`Could not polish the ${target}: ${failures[0] ?? 'the model returned unusable output'}`);
	}

	const newBody = `${outputs.filter((text) => text.length > 0).join('\n\n')}\n`;
	const newContent = frontmatter ? `${frontmatter.trimEnd()}\n\n${newBody}` : newBody;
	const normalised = normaliseOriginal(content, frontmatter, body);
	if (newContent === normalised) {
		return { content: normalised, changed: false, totalChunks: total, cachedChunks, sentChunks, polishedChunks, failedChunks, failures };
	}

	// Guard against a semantic no-op hidden behind whitespace differences.
	const effectiveChanged = outputs.some((text, i) => text !== (chunks[i]?.text.trim() ?? ''));
	return {
		content: newContent,
		changed: effectiveChanged || newContent !== normalised,
		totalChunks: total,
		cachedChunks,
		sentChunks,
		polishedChunks,
		failedChunks,
		failures,
	};
}
