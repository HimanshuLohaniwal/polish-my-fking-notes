export interface Chunk {
	text: string;
	words: number;
}

/** Target maximum size of one model request. Kept small for slow local models. */
export const MAX_CHUNK_WORDS = 200;

const HEADING_LINE = /^ {0,3}#{1,6}[ \t]+\S/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;

export function countWords(text: string): number {
	const matches = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu);
	return matches ? matches.length : 0;
}

function hasOddCount(line: string, delimiter: string): boolean {
	return (line.split(delimiter).length - 1) % 2 === 1;
}

interface BlockState {
	fenceChar: string | null;
	fenceLen: number;
	inMath: boolean;
	inComment: boolean;
}

function protectedState(line: string, state: BlockState): BlockState {
	const next: BlockState = { ...state };
	if (state.fenceChar !== null) {
		const close = new RegExp(`^ {0,3}${state.fenceChar}{${state.fenceLen},}[ \\t]*$`);
		if (close.test(line)) {
			next.fenceChar = null;
			next.fenceLen = 0;
		}
		return next;
	}
	if (state.inMath) {
		if (hasOddCount(line, '$$')) {
			next.inMath = false;
		}
		return next;
	}
	if (state.inComment) {
		if (hasOddCount(line, '%%')) {
			next.inComment = false;
		}
		return next;
	}
	const fence = FENCE_OPEN.exec(line);
	if (fence?.[1]) {
		next.fenceChar = fence[1].startsWith('`') ? '`' : '~';
		next.fenceLen = fence[1].length;
		return next;
	}
	if (line.includes('$$') && hasOddCount(line, '$$')) {
		next.inMath = true;
		return next;
	}
	if (line.includes('%%') && hasOddCount(line, '%%')) {
		next.inComment = true;
	}
	return next;
}

function isProtected(state: BlockState): boolean {
	return state.fenceChar !== null || state.inMath || state.inComment;
}

/**
 * Splits a note body into blocks: each Markdown heading starts a new block.
 * Headings inside fenced code, math blocks or Obsidian comments are ignored.
 */
export function splitIntoBlocks(body: string): string[] {
	const lines = body.split('\n');
	const blocks: string[] = [];
	let current: string[] = [];
	let state: BlockState = { fenceChar: null, fenceLen: 0, inMath: false, inComment: false };

	const flush = () => {
		const text = current.join('\n').trim();
		if (text.length > 0) {
			blocks.push(text);
		}
		current = [];
	};

	for (const line of lines) {
		if (!isProtected(state) && HEADING_LINE.test(line) && current.some((existing) => existing.trim().length > 0)) {
			flush();
		}
		current.push(line);
		state = protectedState(line, state);
	}
	flush();
	return blocks;
}

interface Unit {
	text: string;
	words: number;
}

/**
 * Splits text on blank lines that are outside code fences, math blocks and comments.
 */
function splitUnits(text: string): Unit[] {
	const lines = text.split('\n');
	const units: Unit[] = [];
	let current: string[] = [];
	let state: BlockState = { fenceChar: null, fenceLen: 0, inMath: false, inComment: false };

	const flush = () => {
		const value = current.join('\n').trim();
		if (value.length > 0) {
			units.push({ text: value, words: countWords(value) });
		}
		current = [];
	};

	for (const line of lines) {
		if (line.trim().length === 0 && !isProtected(state)) {
			flush();
			continue;
		}
		current.push(line);
		state = protectedState(line, state);
	}
	flush();
	return units;
}

/**
 * Splits an overlong prose line at sentence boundaries. A single line with no
 * sentence breaks is left as it is (splitting mid-sentence would hurt quality).
 */
function splitLongLine(line: string, maxWords: number): string[] {
	if (countWords(line) <= maxWords) {
		return [line];
	}
	const sentences = line.split(/(?<=[.!?])\s+/);
	if (sentences.length <= 1) {
		return [line];
	}
	const pieces: string[] = [];
	let current = '';
	let currentWords = 0;
	for (const sentence of sentences) {
		const words = countWords(sentence);
		if (current.length > 0 && currentWords + words > maxWords) {
			pieces.push(current);
			current = sentence;
			currentWords = words;
		} else {
			current = current.length > 0 ? `${current} ${sentence}` : sentence;
			currentWords += words;
		}
	}
	if (current.length > 0) {
		pieces.push(current);
	}
	return pieces;
}

/**
 * Breaks a unit that is larger than the limit at line or sentence boundaries,
 * never splitting inside fenced code, math or comment blocks.
 */
function splitLongUnit(unit: Unit, maxWords: number): Unit[] {
	if (unit.words <= maxWords) {
		return [unit];
	}
	const lines = unit.text.split('\n');
	const pieces: Unit[] = [];
	let current: string[] = [];
	let currentWords = 0;
	let state: BlockState = { fenceChar: null, fenceLen: 0, inMath: false, inComment: false };

	const flush = () => {
		const value = current.join('\n').trim();
		if (value.length > 0) {
			pieces.push({ text: value, words: currentWords });
		}
		current = [];
		currentWords = 0;
	};

	for (const rawLine of lines) {
		const segments = isProtected(state) ? [rawLine] : splitLongLine(rawLine, maxWords);
		for (const line of segments) {
			const lineWords = countWords(line);
			const canSplitHere = !isProtected(state);
			if (canSplitHere && current.length > 0 && currentWords + lineWords > maxWords) {
				flush();
			}
			current.push(line);
			currentWords += lineWords;
			state = protectedState(line, state);
		}
	}
	if (current.length > 0 && currentWords > 0) {
		flush();
	}
	return pieces.length > 0 ? pieces : [unit];
}

/**
 * Splits an oversized block at paragraph boundaries, then packs paragraphs
 * into pieces of at most maxWords (a single huge paragraph is split by lines).
 */
export function splitOversizedBlock(block: string, maxWords: number): string[] {
	const units: Unit[] = [];
	for (const unit of splitUnits(block)) {
		if (unit.words > maxWords) {
			units.push(...splitLongUnit(unit, maxWords));
		} else {
			units.push(unit);
		}
	}

	const pieces: string[] = [];
	let current: string[] = [];
	let currentWords = 0;
	for (const unit of units) {
		if (current.length > 0 && currentWords + unit.words > maxWords) {
			pieces.push(current.join('\n\n'));
			current = [];
			currentWords = 0;
		}
		current.push(unit.text);
		currentWords += unit.words;
	}
	if (current.length > 0) {
		pieces.push(current.join('\n\n'));
	}
	return pieces;
}

/**
 * Splits a note body into model-sized chunks. Small blocks are packed together
 * up to maxWords so tiny sections do not each trigger a separate model call.
 */
export function chunkBody(body: string, maxWords: number = MAX_CHUNK_WORDS): Chunk[] {
	if (body.trim().length === 0) {
		return [];
	}

	const rawBlocks = splitIntoBlocks(body);
	const blocks: string[] = [];
	for (const block of rawBlocks) {
		if (countWords(block) > maxWords) {
			blocks.push(...splitOversizedBlock(block, maxWords));
		} else {
			blocks.push(block);
		}
	}

	const chunks: string[] = [];
	let current = '';
	let currentWords = 0;
	for (const block of blocks) {
		const words = countWords(block);
		if (current.length > 0 && currentWords + words > maxWords) {
			chunks.push(current);
			current = '';
			currentWords = 0;
		}
		current = current.length > 0 ? `${current}\n\n${block}` : block;
		currentWords += words;
	}
	if (current.length > 0) {
		chunks.push(current);
	}

	return chunks.map((text) => ({ text, words: countWords(text) }));
}
