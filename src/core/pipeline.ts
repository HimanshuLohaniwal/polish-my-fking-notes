import { protectMarkdown, restoreMarkdown } from './protect';
import { stripOuterCodeFence } from './prompt';

/**
 * Error with a message that is safe to show directly to the user.
 */
export class PolishError extends Error {}

export interface SplitNote {
	frontmatter: string | null;
	body: string;
}

/**
 * Splits YAML frontmatter from the note body. Line endings are normalized to LF.
 */
export function splitFrontmatter(content: string): SplitNote {
	const normalized = content.replace(/\r\n/g, '\n');
	const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized);
	if (!match) {
		return { frontmatter: null, body: normalized };
	}
	return { frontmatter: match[0], body: normalized.slice(match[0].length) };
}

/**
 * A note opts out of polishing when its frontmatter contains `polish: false`
 * (also accepts no/off).
 */
export function isPolishDisabled(content: string): boolean {
	const { frontmatter } = splitFrontmatter(content);
	if (!frontmatter) {
		return false;
	}
	return /(^|\n)[ \t]*polish[ \t]*:[ \t]*(false|no|off)[ \t]*(\n|$)/i.test(frontmatter);
}

export function countWords(text: string): number {
	const matches = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu);
	return matches ? matches.length : 0;
}

export interface PreparedNote {
	title: string;
	frontmatter: string | null;
	body: string;
	protectedBody: string;
	originals: string[];
}

/**
 * Step 1 of the pipeline: keep frontmatter aside and replace protected
 * snippets in the body with placeholder tokens.
 */
export function prepareNote(content: string, title: string): PreparedNote {
	const { frontmatter, body } = splitFrontmatter(content);
	const { text, originals } = protectMarkdown(body);
	return { title, frontmatter, body, protectedBody: text, originals };
}

export function buildUserMessage(prepared: PreparedNote): string {
	return `Note title: ${prepared.title}\n\nNote body (Markdown):\n\n${prepared.protectedBody}`;
}

/**
 * Step 3 of the pipeline: clean up the model output, restore every protected
 * snippet and put the original frontmatter back. Throws PolishError if the
 * model dropped or invented a placeholder.
 */
export function assemblePolishedNote(prepared: PreparedNote, rawOutput: string): string {
	const cleaned = stripOuterCodeFence(rawOutput.replace(/\r\n/g, '\n'));
	const { text: restored, missing, unexpected } = restoreMarkdown(cleaned, prepared.originals);

	if (missing.length > 0 || unexpected.length > 0) {
		const parts: string[] = [];
		if (missing.length > 0) {
			parts.push(`dropped ${missing.length} protected snippet${missing.length === 1 ? '' : 's'}`);
		}
		if (unexpected.length > 0) {
			parts.push(`invented ${unexpected.length} placeholder${unexpected.length === 1 ? '' : 's'}`);
		}
		throw new PolishError(`The model ${parts.join(' and ')}, so nothing was changed. Try again.`);
	}

	const body = restored.trim();
	if (!body) {
		throw new PolishError('The model returned an empty note, so nothing was changed.');
	}

	if (prepared.frontmatter) {
		return `${prepared.frontmatter.trimEnd()}\n\n${body}\n`;
	}
	return `${body}\n`;
}
