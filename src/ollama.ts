import { requestUrl } from 'obsidian';
import type { ChatMessage } from './core/prompt';

export interface OllamaChatOptions {
	baseUrl: string;
	model: string;
	temperature: number;
}

export interface OllamaChatResult {
	content: string;
}

function apiBase(baseUrl: string): string {
	return baseUrl.trim().replace(/\/+$/, '') || 'http://localhost:11434';
}

function describeNetworkError(baseUrl: string, error: unknown): string {
	const detail = error instanceof Error ? error.message : String(error);
	return `Could not reach Ollama at ${apiBase(baseUrl)} (${detail}). Is Ollama running?`;
}

/**
 * Lists installed model names via /api/tags. Also used as a connection test.
 */
export async function listOllamaModels(baseUrl: string): Promise<string[]> {
	let response;
	try {
		response = await requestUrl({ url: `${apiBase(baseUrl)}/api/tags`, method: 'GET', throw: false });
	} catch (error) {
		throw new Error(describeNetworkError(baseUrl, error));
	}
	if (response.status < 200 || response.status >= 300) {
		throw new Error(`Ollama responded with HTTP ${response.status}.`);
	}
	const data = response.json as { models?: Array<{ name?: string }> } | null;
	const names = (data?.models ?? [])
		.map((model) => model.name)
		.filter((name): name is string => typeof name === 'string' && name.length > 0);
	return names.sort((a, b) => a.localeCompare(b));
}

/**
 * Sends a non-streaming chat completion request to the local Ollama server.
 */
export async function chatWithOllama(options: OllamaChatOptions, messages: ChatMessage[], keepAlive = '10m', numCtx = 8192): Promise<string> {
	let response;
	try {
		response = await requestUrl({
			url: `${apiBase(options.baseUrl)}/api/chat`,
			method: 'POST',
			contentType: 'application/json',
			throw: false,
			body: JSON.stringify({
				model: options.model,
				stream: false,
				keep_alive: keepAlive,
				options: { temperature: options.temperature, num_ctx: numCtx },
				messages,
			}),
		});
	} catch (error) {
		throw new Error(describeNetworkError(options.baseUrl, error));
	}

	const data = response.json as OllamaChatResult & { error?: string; message?: { content?: string } } | null;
	if (response.status < 200 || response.status >= 300 || data?.error) {
		throw new Error(data?.error ?? `Ollama responded with HTTP ${response.status}.`);
	}
	return data?.message?.content ?? '';
}
