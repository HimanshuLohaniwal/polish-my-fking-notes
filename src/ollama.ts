import { requestUrl } from 'obsidian';
import { PolishError } from './core/errors';
import type { ChatMessage } from './core/prompt';

/** Context window used per request. Chunks are small, so 4096 is plenty and faster on CPU. */
export const DEFAULT_OLLAMA_NUM_CTX = 4096;
/** Safety net for a single section request. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;

export interface OllamaChatOptions {
	baseUrl: string;
	model: string;
	temperature: number;
}

export interface OllamaChatRequest {
	/** Maximum tokens the model may generate for this reply (num_predict). */
	maxOutputTokens: number;
	/** Abandon waiting for the reply after this many milliseconds. */
	timeoutMs?: number;
	keepAlive?: string;
	numCtx?: number;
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
		throw new PolishError(describeNetworkError(baseUrl, error));
	}
	if (response.status < 200 || response.status >= 300) {
		throw new PolishError(`Ollama responded with HTTP ${response.status}.`);
	}
	const data = response.json as { models?: Array<{ name?: string }> } | null;
	const names = (data?.models ?? [])
		.map((model) => model.name)
		.filter((name): name is string => typeof name === 'string' && name.length > 0);
	return names.sort((a, b) => a.localeCompare(b));
}

/**
 * Sends a non-streaming chat completion request to the local Ollama server.
 * Generation is capped with `num_predict` and the wait with a timeout, so a
 * looping model cannot keep the plugin busy for minutes.
 */
export async function chatWithOllama(options: OllamaChatOptions, messages: ChatMessage[], request: OllamaChatRequest): Promise<string> {
	const timeoutMs = request.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
	let timer: number | undefined;

	const timeout = new Promise<never>((_resolve, reject) => {
		timer = window.setTimeout(() => {
			reject(
				new PolishError(
					`Ollama did not answer within ${Math.round(timeoutMs / 1000)} seconds, so the request was abandoned. Try again, or raise the request timeout in settings.`,
				),
			);
		}, timeoutMs);
	});

	let response;
	try {
		response = await Promise.race([
			requestUrl({
				url: `${apiBase(options.baseUrl)}/api/chat`,
				method: 'POST',
				contentType: 'application/json',
				throw: false,
				body: JSON.stringify({
					model: options.model,
					stream: false,
					keep_alive: request.keepAlive ?? '10m',
					options: {
						temperature: options.temperature,
						num_ctx: request.numCtx ?? DEFAULT_OLLAMA_NUM_CTX,
						num_predict: request.maxOutputTokens,
					},
					messages,
				}),
			}),
			timeout,
		]);
	} catch (error) {
		if (error instanceof PolishError) {
			throw error;
		}
		throw new PolishError(describeNetworkError(options.baseUrl, error));
	} finally {
		if (timer !== undefined) {
			window.clearTimeout(timer);
		}
	}

	const data = response.json as (OllamaChatResult & { error?: string; message?: { content?: string } }) | null;
	if (response.status < 200 || response.status >= 300 || data?.error) {
		throw new PolishError(data?.error ?? `Ollama responded with HTTP ${response.status}.`);
	}
	return data?.message?.content ?? '';
}

export interface OllamaChatResult {
	content: string;
}
