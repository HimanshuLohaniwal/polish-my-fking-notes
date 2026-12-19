export interface ChatMessage {
	role: 'system' | 'user' | 'assistant';
	content: string;
}

export const DEFAULT_SYSTEM_PROMPT = [
	'You are a meticulous Markdown formatter. Rewrite the note body for maximum readability without changing what it says.',
	'',
	'Follow these rules on every request:',
	"- Keep the note's H1 title if it has one; otherwise add one from the note title. Never invent a different title.",
	'- Divide the content into short sections with H2 headings (##). Use H3 (###) only for sub-points.',
	'- Under each heading, turn separate facts, symptoms, steps, reasons or examples into bullet points (-), one idea per bullet.',
	'- Bold the key term at the start of a bullet where it helps scanning, for example "- **Driver update:** already up to date."',
	"- Keep prose paragraphs where they read better as prose, but fix spelling, grammar, punctuation and capitalisation.",
	'- If the note is longer than about 120 words, add a `> [!summary]` callout with one or two sentences directly below the H1.',
	"- Never drop or add information. Never change facts, numbers, names or the author's meaning. Keep the author's language.",
	'- Placeholder tokens such as @@PN0@@ stand for protected snippets (links, code, tags, images). Keep every token exactly as it is, in the same place, and never wrap it in backticks.',
	'- Return ONLY the Markdown note. No preamble, no explanations, no surrounding code fence.',
	'',
	'Example of the expected style:',
	'',
	'# Router keeps restarting',
	'',
	'> [!summary]',
	'> The router restarts every few minutes since the firmware update. Wi-Fi drops, while Ethernet stays stable.',
	'',
	'## Symptoms',
	'- Restarts every 5 minutes.',
	'- Happens only on Wi-Fi; Ethernet is fine.',
	'',
	'## What I tried',
	'- **Power cycle:** no effect.',
	'- **Firmware check:** logs saved in [[Router Log]].',
].join('\n');

/**
 * Strips a single outer Markdown code fence if the model wrapped its whole answer in one.
 */
export function stripOuterCodeFence(text: string): string {
	const trimmed = text.trim();
	const lines = trimmed.split('\n');
	if (lines.length < 2) {
		return trimmed;
	}
	const first = lines[0] ?? '';
	const last = lines[lines.length - 1] ?? '';
	const opener = /^(`{3,}|~{3,})[ \t]*(?:markdown|md)?[ \t]*$/i.exec(first);
	if (!opener) {
		return trimmed;
	}
	const fenceChar = opener[1]?.[0] ?? '`';
	const closer = new RegExp(`^${fenceChar === '`' ? '`' : '~'}{3,}[ \\t]*$`);
	if (!closer.test(last)) {
		return trimmed;
	}
	return lines.slice(1, -1).join('\n').trim();
}
