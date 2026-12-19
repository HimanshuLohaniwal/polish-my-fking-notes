import { describe, expect, it } from 'vitest';
import { assemblePolishedNote, buildUserMessage, prepareNote } from '../src/core/pipeline';
import { DEFAULT_SYSTEM_PROMPT } from '../src/core/prompt';

/**
 * Live end-to-end check against a running Ollama server. Skipped unless
 * POLISH_NOTES_LIVE=1 is set, so offline/CI runs stay deterministic.
 */
const live = process.env.POLISH_NOTES_LIVE === '1';
const OLLAMA_URL = process.env.OLLAMA_URL ?? 'http://localhost:11434';
const MODEL = process.env.OLLAMA_MODEL ?? 'qwen2.5-coder:7b';

const NOTE = [
	'---',
	'title: Wifi dropping',
	'source: personal',
	'---',
	'# Wifi dropping',
	'',
	'wifi keeps dropping on laptop. i tried restarting router and it worked for 10 mins then again same issue. maybe driver problem?',
	'tried updating driver from device manager, said best driver installed. ethernet works fine.',
	'incident notes are in [[Router Reset Log]] and the command I ran was `ipconfig /flushdns`.',
	'',
	'```bash',
	'netsh wlan show interfaces',
	'```',
	'',
	'related: https://example.com/wifi-help #network/troubleshooting ^wifi-incident',
	'',
].join('\n');

describe.runIf(live)('live Ollama integration', () => {
	it('polishes a rough note while preserving every protected snippet and the frontmatter', async () => {
		const prepared = prepareNote(NOTE, 'Wifi dropping');
		const response = await fetch(`${OLLAMA_URL}/api/chat`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				model: MODEL,
				stream: false,
				keep_alive: '10m',
				options: { temperature: 0.1, num_ctx: 8192 },
				messages: [
					{ role: 'system', content: DEFAULT_SYSTEM_PROMPT },
					{ role: 'user', content: buildUserMessage(prepared) },
				],
			}),
		});
		expect(response.ok).toBe(true);
		const data = (await response.json()) as { message?: { content?: string } };
		const raw = data.message?.content ?? '';

		const result = assemblePolishedNote(prepared, raw);

		expect(result.startsWith('---\ntitle: Wifi dropping\nsource: personal\n---\n\n')).toBe(true);
		expect(result).toContain('[[Router Reset Log]]');
		expect(result).toContain('`ipconfig /flushdns`');
		expect(result).toContain('```bash\nnetsh wlan show interfaces\n```');
		expect(result).toContain('https://example.com/wifi-help');
		expect(result).toContain('#network/troubleshooting');
		expect(result).toContain('^wifi-incident');
		expect(result).not.toContain('@@PN');
		expect(result).toMatch(/^## .+/m);
		expect(result).toMatch(/^- .+/m);
		expect(result).not.toBe(NOTE);
		console.log('\n--- Model output for the sample note ---\n' + raw);
	}, 180_000);
});
