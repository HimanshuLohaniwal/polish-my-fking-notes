import { App, Notice, PluginSettingTab, type SettingDefinitionItem } from 'obsidian';
import { DEFAULT_SYSTEM_PROMPT } from './core/prompt';
import { listOllamaModels } from './ollama';
import type PolishNotesPlugin from './main';

export interface PolishNotesSettings {
	ollamaUrl: string;
	model: string;
	autoFormat: boolean;
	idleDelaySeconds: number;
	temperature: number;
	requestTimeoutSeconds: number;
	systemPrompt: string;
}

export const DEFAULT_SETTINGS: PolishNotesSettings = {
	ollamaUrl: 'http://localhost:11434',
	model: 'qwen2.5-coder:7b',
	autoFormat: false,
	idleDelaySeconds: 20,
	temperature: 0.1,
	requestTimeoutSeconds: 120,
	systemPrompt: DEFAULT_SYSTEM_PROMPT,
};

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) {
		return fallback;
	}
	return Math.min(max, Math.max(min, value));
}

/**
 * Merges stored settings with defaults and clamps values that may be stale or
 * hand-edited in data.json.
 */
export function sanitizeSettings(stored: unknown): PolishNotesSettings {
	const source = (stored && typeof stored === 'object' ? stored : {}) as Partial<PolishNotesSettings>;
	const ollamaUrl =
		typeof source.ollamaUrl === 'string' && source.ollamaUrl.trim().length > 0 ? source.ollamaUrl.trim() : DEFAULT_SETTINGS.ollamaUrl;
	const model = typeof source.model === 'string' && source.model.trim().length > 0 ? source.model.trim() : DEFAULT_SETTINGS.model;
	const systemPrompt =
		typeof source.systemPrompt === 'string' && source.systemPrompt.trim().length > 0 ? source.systemPrompt : DEFAULT_SYSTEM_PROMPT;
	return {
		ollamaUrl,
		model,
		autoFormat: source.autoFormat === undefined ? DEFAULT_SETTINGS.autoFormat : Boolean(source.autoFormat),
		idleDelaySeconds: clampNumber(source.idleDelaySeconds, 5, 60, DEFAULT_SETTINGS.idleDelaySeconds),
		temperature: clampNumber(source.temperature, 0, 1, DEFAULT_SETTINGS.temperature),
		requestTimeoutSeconds: clampNumber(source.requestTimeoutSeconds, 30, 600, DEFAULT_SETTINGS.requestTimeoutSeconds),
		systemPrompt,
	};
}

/**
 * Declarative settings tab (Obsidian 1.13+). Controls are bound to keys on
 * `plugin.settings`; values are persisted through `setControlValue`.
 */
export class PolishNotesSettingTab extends PluginSettingTab {
	private readonly plugin: PolishNotesPlugin;

	constructor(app: App, plugin: PolishNotesPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	override getControlValue(key: string): unknown {
		return (this.plugin.settings as unknown as Record<string, unknown>)[key];
	}

	override async setControlValue(key: string, value: unknown): Promise<void> {
		(this.plugin.settings as unknown as Record<string, unknown>)[key] = value;
		await this.plugin.saveSettings();
		if (key === 'autoFormat') {
			this.plugin.onSettingsChanged();
		}
	}

	override getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				type: 'group',
				heading: 'Ollama',
				items: [
					{
						name: 'Ollama URL',
						desc: 'Address of your local Ollama server.',
						control: {
							type: 'text',
							key: 'ollamaUrl',
							placeholder: DEFAULT_SETTINGS.ollamaUrl,
							defaultValue: DEFAULT_SETTINGS.ollamaUrl,
						},
					},
					{
						name: 'Model',
						desc: 'Name of an installed Ollama model, for example qwen2.5-coder:7b.',
						control: {
							type: 'text',
							key: 'model',
							placeholder: DEFAULT_SETTINGS.model,
							defaultValue: DEFAULT_SETTINGS.model,
						},
					},
					{
						name: 'Connection test',
						desc: 'Check that the Ollama server is reachable and list its installed models.',
						render: (setting) => {
							setting
								.setName('Connection test')
								.setDesc('Check that the Ollama server is reachable and list its installed models.')
								.addButton((button) =>
									button.setButtonText('Test connection').onClick(async () => {
										button.setDisabled(true);
										try {
											const models = await listOllamaModels(this.plugin.settings.ollamaUrl);
											if (models.length === 0) {
												new Notice('Connected to Ollama, but no models are installed.');
												return;
											}
											const installed = models.includes(this.plugin.settings.model);
											const suffix = installed ? '' : ` "${this.plugin.settings.model}" is not in that list.`;
											new Notice(`Connected to Ollama. Installed models: ${models.join(', ')}.${suffix}`);
										} catch (error) {
											new Notice(error instanceof Error ? error.message : String(error), 10_000);
										} finally {
											button.setDisabled(false);
										}
									}),
								);
						},
					},
				],
			},
			{
				type: 'group',
				heading: 'Formatting behaviour',
				items: [
					{
						name: 'Auto-polish while writing',
						desc: 'Automatically polish the whole active note after you pause typing. Off by default: when off, nothing runs until you use a command or shortcut. The result can be undone with Ctrl+Z.',
						control: { type: 'toggle', key: 'autoFormat' },
					},
					{
						name: 'Idle delay',
						desc: 'How long to wait after your last keystroke before polishing.',
						control: {
							type: 'slider',
							key: 'idleDelaySeconds',
							min: 5,
							max: 60,
							step: 1,
							displayFormat: (value) => `${value} seconds`,
						},
					},
					{
						name: 'Temperature',
						desc: 'Lower is more consistent. 0.1 is recommended for formatting.',
						control: {
							type: 'slider',
							key: 'temperature',
							min: 0,
							max: 1,
							step: 0.05,
							displayFormat: (value) => value.toFixed(2),
						},
					},
					{
						name: 'Request timeout',
						desc: 'Abandon a section if the model has not answered in this time. Raise it if your computer is slow.',
						control: {
							type: 'slider',
							key: 'requestTimeoutSeconds',
							min: 30,
							max: 600,
							step: 10,
							displayFormat: (value) => `${value} seconds`,
						},
					},
				],
			},
			{
				type: 'group',
				heading: 'Instructions',
				items: [
					{
						name: 'Formatting instructions',
						desc: 'System prompt sent to the model with every note. Tokens like @@PN0@@ stand for protected snippets and must be left untouched. The note context is added automatically.',
						control: { type: 'textarea', key: 'systemPrompt', rows: 16 },
					},
					{
						name: 'Reset instructions',
						desc: 'Restore the default academic note formatting instructions.',
						render: (setting) => {
							setting
								.setName('Reset instructions')
								.setDesc('Restore the default academic note formatting instructions.')
								.addButton((button) =>
									button.setButtonText('Reset to default').onClick(async () => {
										this.plugin.settings.systemPrompt = DEFAULT_SYSTEM_PROMPT;
										await this.plugin.saveSettings();
										this.update();
										new Notice('Instructions reset to default.');
									}),
								);
						},
					},
				],
			},
			{
				name: 'Skipping a note',
				desc: 'Add polish: false to the frontmatter of a note to skip it in both manual and automatic polishing.',
			},
		];
	}
}
