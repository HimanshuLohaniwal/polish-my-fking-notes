import { MarkdownView, Notice, Plugin, type Editor, type MarkdownFileInfo } from 'obsidian';
import { computeTextEdit } from './core/diff';
import { assemblePolishedNote, buildUserMessage, countWords, isPolishDisabled, PolishError, prepareNote } from './core/pipeline';
import { DEFAULT_SYSTEM_PROMPT, type ChatMessage } from './core/prompt';
import { chatWithOllama } from './ollama';
import { DEFAULT_SETTINGS, PolishNotesSettingTab, type PolishNotesSettings } from './settings';
import { DiffModal } from './ui/diff-modal';

const MIN_AUTO_WORDS = 12;
const AUTO_ERROR_COOLDOWN_MS = 60_000;
const STATUS_RESET_MS = 4000;

type StatusState = 'idle' | 'polishing' | 'polished' | 'error';

const STATUS_LABELS: Record<StatusState, string> = {
	idle: 'Polish Notes: idle',
	polishing: 'Polish Notes: polishing…',
	polished: 'Polish Notes: polished',
	error: 'Polish Notes: error',
};

export default class PolishNotesPlugin extends Plugin {
	settings: PolishNotesSettings = { ...DEFAULT_SETTINGS };

	private statusBarEl: HTMLElement | null = null;
	private statusResetTimer: number | null = null;
	private idleTimer: number | null = null;
	private autoBusy = false;
	private pendingAuto = false;
	private manualBusy = false;
	private selfApplying = false;
	private lastAppliedContent: string | null = null;
	private lastAutoErrorAt = 0;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.statusBarEl = this.addStatusBarItem();
		this.setStatus('idle');

		this.addRibbonIcon('sparkles', 'Polish current note', () => {
			void this.polishActiveNote();
		});

		this.addCommand({
			id: 'polish-current-note',
			name: 'Polish current note (preview changes)',
			callback: () => {
				void this.polishActiveNote();
			},
		});

		this.addSettingTab(new PolishNotesSettingTab(this.app, this));

		this.registerEvent(
			this.app.workspace.on('editor-change', (editor: Editor, _info: MarkdownView | MarkdownFileInfo) => {
				this.handleEditorChange(editor);
			}),
		);
		this.registerEvent(
			this.app.workspace.on('active-leaf-change', () => {
				this.cancelIdleTimer();
			}),
		);
	}

	onunload(): void {
		this.cancelIdleTimer();
		if (this.statusResetTimer !== null) {
			window.clearTimeout(this.statusResetTimer);
			this.statusResetTimer = null;
		}
	}

	async loadSettings(): Promise<void> {
		const stored = (await this.loadData()) as Partial<PolishNotesSettings> | null;
		const merged = Object.assign({}, DEFAULT_SETTINGS, stored ?? {});
		// Sanitize values that may be stale or hand-edited in data.json.
		merged.ollamaUrl = typeof merged.ollamaUrl === 'string' && merged.ollamaUrl.trim().length > 0 ? merged.ollamaUrl.trim() : DEFAULT_SETTINGS.ollamaUrl;
		merged.model = typeof merged.model === 'string' && merged.model.trim().length > 0 ? merged.model.trim() : DEFAULT_SETTINGS.model;
		merged.autoFormat = Boolean(merged.autoFormat);
		merged.idleDelaySeconds = Number.isFinite(merged.idleDelaySeconds) ? Math.min(60, Math.max(5, merged.idleDelaySeconds)) : DEFAULT_SETTINGS.idleDelaySeconds;
		merged.temperature = Number.isFinite(merged.temperature) ? Math.min(1, Math.max(0, merged.temperature)) : DEFAULT_SETTINGS.temperature;
		merged.systemPrompt = typeof merged.systemPrompt === 'string' && merged.systemPrompt.trim().length > 0 ? merged.systemPrompt : DEFAULT_SYSTEM_PROMPT;
		this.settings = merged;
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	onSettingsChanged(): void {
		if (!this.settings.autoFormat) {
			this.cancelIdleTimer();
		}
	}

	private handleEditorChange(editor: Editor): void {
		if (this.selfApplying) {
			return;
		}
		if (editor.getValue() === this.lastAppliedContent) {
			return;
		}
		this.scheduleAutoTimer();
	}

	private scheduleAutoTimer(): void {
		this.cancelIdleTimer();
		if (!this.settings.autoFormat || this.manualBusy) {
			return;
		}
		const delay = Math.max(5, this.settings.idleDelaySeconds) * 1000;
		this.idleTimer = window.setTimeout(() => {
			this.idleTimer = null;
			void this.runAutoPolish();
		}, delay);
	}

	private cancelIdleTimer(): void {
		if (this.idleTimer !== null) {
			window.clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
	}

	private buildMessages(prepared: ReturnType<typeof prepareNote>): ChatMessage[] {
		return [
			{ role: 'system', content: this.settings.systemPrompt.trim() || DEFAULT_SYSTEM_PROMPT },
			{ role: 'user', content: buildUserMessage(prepared) },
		];
	}

	private chat(messages: ChatMessage[]): Promise<string> {
		return chatWithOllama(
			{
				baseUrl: this.settings.ollamaUrl,
				model: this.settings.model,
				temperature: this.settings.temperature,
			},
			messages,
		);
	}

	private async runAutoPolish(): Promise<void> {
		if (!this.settings.autoFormat || this.manualBusy) {
			return;
		}
		if (this.autoBusy) {
			this.pendingAuto = true;
			return;
		}

		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const file = view?.file;
		if (!view || !file) {
			return;
		}
		const editor = view.editor;
		const snapshot = editor.getValue();
		if (snapshot === this.lastAppliedContent || isPolishDisabled(snapshot)) {
			return;
		}
		const prepared = prepareNote(snapshot, file.basename);
		if (countWords(prepared.body) < MIN_AUTO_WORDS) {
			return;
		}

		this.autoBusy = true;
		this.setStatus('polishing');
		try {
			const raw = await this.chat(this.buildMessages(prepared));
			if (editor.getValue() !== snapshot) {
				// The user kept typing while the model was working: drop the result.
				this.setStatus('idle');
				return;
			}
			const polished = assemblePolishedNote(prepared, raw);
			if (polished === snapshot) {
				this.setStatus('idle');
				return;
			}
			this.applyToEditor(editor, polished);
			this.lastAutoErrorAt = 0;
			this.setStatus('polished');
		} catch (error) {
			const now = Date.now();
			if (now - this.lastAutoErrorAt > AUTO_ERROR_COOLDOWN_MS) {
				this.lastAutoErrorAt = now;
				new Notice(`Polish Notes: ${this.describeError(error)}`);
			}
			this.setStatus('error');
		} finally {
			this.autoBusy = false;
			if (this.pendingAuto) {
				this.pendingAuto = false;
				this.scheduleAutoTimer();
			}
		}
	}

	private async polishActiveNote(): Promise<void> {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const file = view?.file;
		if (!view || !file) {
			new Notice('Open a Markdown note first.');
			return;
		}
		if (this.manualBusy) {
			new Notice('Already polishing, hold on a moment.');
			return;
		}

		const editor = view.editor;
		const snapshot = editor.getValue();
		if (!snapshot.trim()) {
			new Notice('This note is empty.');
			return;
		}
		if (isPolishDisabled(snapshot)) {
			new Notice('Polishing is turned off for this note (polish: false in frontmatter).');
			return;
		}

		this.cancelIdleTimer();
		this.manualBusy = true;
		this.setStatus('polishing');
		try {
			const prepared = prepareNote(snapshot, file.basename);
			const raw = await this.chat(this.buildMessages(prepared));
			if (editor.getValue() !== snapshot) {
				new Notice('The note changed while it was being polished, so the result was discarded. Run the command again.');
				this.setStatus('idle');
				return;
			}
			const polished = assemblePolishedNote(prepared, raw);
			if (polished === snapshot) {
				new Notice('No changes needed, the note is already polished.');
				this.setStatus('idle');
				return;
			}
			new DiffModal(this.app, snapshot, polished, () => {
				if (editor.getValue() !== snapshot) {
					new Notice('The note changed after the preview was created, so it was not applied.');
					return;
				}
				this.applyToEditor(editor, polished);
				this.setStatus('polished');
				new Notice('Note polished. Press Ctrl+Z to undo.');
			}).open();
		} catch (error) {
			new Notice(`Polish Notes: ${this.describeError(error)}`);
			this.setStatus('error');
		} finally {
			this.manualBusy = false;
		}
	}

	private applyToEditor(editor: Editor, newText: string): void {
		const edit = computeTextEdit(editor.getValue(), newText);
		if (!edit) {
			return;
		}
		this.lastAppliedContent = newText;
		this.selfApplying = true;
		try {
			editor.replaceRange(edit.insert, edit.from, edit.to);
		} finally {
			window.setTimeout(() => {
				this.selfApplying = false;
			}, 0);
		}
	}

	private describeError(error: unknown): string {
		if (error instanceof PolishError || error instanceof Error) {
			return error.message;
		}
		return String(error);
	}

	private setStatus(state: StatusState): void {
		if (this.statusResetTimer !== null) {
			window.clearTimeout(this.statusResetTimer);
			this.statusResetTimer = null;
		}
		this.statusBarEl?.setText(STATUS_LABELS[state]);
		if (state === 'polished' || state === 'error') {
			this.statusResetTimer = window.setTimeout(() => {
				this.statusResetTimer = null;
				this.setStatus('idle');
			}, STATUS_RESET_MS);
		}
	}
}
