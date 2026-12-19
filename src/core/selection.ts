export interface SelectionParts {
	/** Whitespace before the selected text (indentation, leading newlines). */
	leadingWhitespace: string;
	/** The selected text without surrounding whitespace. */
	core: string;
	/** Whitespace after the selected text (trailing newlines, spaces). */
	trailingWhitespace: string;
}

/**
 * Splits the whitespace around a selected passage so only the meaningful
 * text is sent to the model and the surrounding layout is kept on apply.
 */
export function splitSelectionWhitespace(text: string): SelectionParts {
	const leadingWhitespace = /^\s*/.exec(text)?.[0] ?? '';
	const rest = text.slice(leadingWhitespace.length);
	const trailingWhitespace = /\s*$/.exec(rest)?.[0] ?? '';
	const core = rest.slice(0, rest.length - trailingWhitespace.length);
	return { leadingWhitespace, core, trailingWhitespace };
}

/**
 * Puts a polished passage back between the original surrounding whitespace.
 * The trailing newline that polishContent adds is dropped because the
 * selection's own trailing whitespace is preserved instead.
 */
export function wrapPolishedSelection(parts: SelectionParts, polishedCore: string): string {
	return `${parts.leadingWhitespace}${polishedCore.trimEnd()}${parts.trailingWhitespace}`;
}
