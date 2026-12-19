export interface ProtectedText {
	text: string;
	originals: string[];
}

export interface RestoreResult {
	text: string;
	missing: number[];
	unexpected: string[];
}

type Stash = (value: string) => string;

export function tokenFor(index: number): string {
	return `@@PN${index}@@`;
}

function countOccurrences(line: string, delimiter: string): number {
	return line.split(delimiter).length - 1;
}

/**
 * Replaces anything the model must not rewrite (code blocks, math, comments,
 * wikilinks, embeds, links, URLs, tags, footnote refs, block ids, Templater
 * snippets) with @@PN<n>@@ placeholder tokens.
 */
export function protectMarkdown(input: string): ProtectedText {
	const originals: string[] = [];
	const stash: Stash = (value) => {
		const index = originals.length;
		originals.push(value);
		return tokenFor(index);
	};

	const lines = input.split('\n');
	const outputLines: string[] = [];
	let index = 0;

	while (index < lines.length) {
		const line = lines[index] ?? '';

		// Fenced code block (``` or ~~~), including unclosed fences through EOF.
		const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line);
		if (fence?.[1]) {
			const marker = fence[1];
			const fenceChar = marker.startsWith('`') ? '`' : '~';
			const closePattern = new RegExp(`^ {0,3}${fenceChar}{${marker.length},}[ \\t]*$`);
			const block: string[] = [line];
			index += 1;
			while (index < lines.length) {
				const next = lines[index] ?? '';
				block.push(next);
				index += 1;
				if (closePattern.test(next)) {
					break;
				}
			}
			outputLines.push(stash(block.join('\n')));
			continue;
		}

		// Multi-line display math block: an odd number of $$ on the line.
		if (line.includes('$$') && countOccurrences(line, '$$') % 2 === 1) {
			const block: string[] = [line];
			index += 1;
			while (index < lines.length) {
				const next = lines[index] ?? '';
				block.push(next);
				index += 1;
				if (countOccurrences(next, '$$') % 2 === 1) {
					break;
				}
			}
			outputLines.push(stash(block.join('\n')));
			continue;
		}

		// Multi-line Obsidian comment: an odd number of %% on the line.
		if (line.includes('%%') && countOccurrences(line, '%%') % 2 === 1) {
			const block: string[] = [line];
			index += 1;
			while (index < lines.length) {
				const next = lines[index] ?? '';
				block.push(next);
				index += 1;
				if (countOccurrences(next, '%%') % 2 === 1) {
					break;
				}
			}
			outputLines.push(stash(block.join('\n')));
			continue;
		}

		// Thematic breaks (horizontal rules) on their own line.
		if (/^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/.test(line)) {
			outputLines.push(stash(line));
			index += 1;
			continue;
		}

		outputLines.push(protectInline(line, stash));
		index += 1;
	}

	return { text: outputLines.join('\n'), originals };
}

function protectInline(line: string, stash: Stash): string {
	let result = line;

	// Inline code first, so nothing inside it is treated as a link or tag.
	result = result.replace(/`+[^`\n]+`+/g, (match) => stash(match));

	// Inline math: $$...$$ and $...$
	result = result.replace(/\$\$[^$\n]+\$\$/g, (match) => stash(match));
	result = result.replace(/\$[^$\n]+\$/g, (match) => stash(match));

	// Obsidian comments and HTML comments.
	result = result.replace(/%%[^%\n]*%%/g, (match) => stash(match));
	result = result.replace(/<!--.*?-->/g, (match) => stash(match));

	// Footnote references such as [^1].
	result = result.replace(/\[\^[^\]]+\]/g, (match) => stash(match));

	// Wikilinks and embeds.
	result = result.replace(/!?\[\[[^\]]+\]\]/g, (match) => stash(match));

	// Markdown links and images.
	result = result.replace(/!?\[[^\]]*\]\([^)]*\)/g, (match) => stash(match));

	// Templater snippets.
	result = result.replace(/<%.*?%>/g, (match) => stash(match));

	// Autolinks and bare URLs.
	result = result.replace(/<https?:\/\/[^>\s]+>/g, (match) => stash(match));
	result = result.replace(/https?:\/\/[^\s<>()[\]`]+/g, (match) => stash(match));

	// Obsidian tags (#tag, #nested/tag) that are not part of a word.
	result = result.replace(/(^|[^\w/])(#[\p{L}_][\p{L}\p{N}_/-]*)/gu, (_match, prefix: string, tag: string) => `${prefix}${stash(tag)}`);

	// Block identifiers at the end of a line: ^block-id
	result = result.replace(/(^|\s)(\^[A-Za-z0-9-]+)(?=\s*$)/g, (_match, prefix: string, id: string) => `${prefix}${stash(id)}`);

	return result;
}

/**
 * Puts the protected snippets back. Reports tokens the model dropped and
 * tokens it invented so the caller can refuse to apply a broken result.
 */
export function restoreMarkdown(output: string, originals: string[]): RestoreResult {
	const unexpected = new Set<string>();
	for (const match of output.matchAll(/@@PN(\d+)@@/g)) {
		const tokenIndex = Number(match[1]);
		if (!Number.isInteger(tokenIndex) || tokenIndex < 0 || tokenIndex >= originals.length) {
			unexpected.add(match[0]);
		}
	}

	const missing: number[] = [];
	let text = output;
	originals.forEach((original, tokenIndex) => {
		const token = tokenFor(tokenIndex);
		if (!text.includes(token)) {
			missing.push(tokenIndex);
			return;
		}
		text = text.replaceAll(token, original);
	});

	return { text, missing, unexpected: [...unexpected] };
}
