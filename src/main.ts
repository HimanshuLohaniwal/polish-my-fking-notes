import { MarkdownView, Notice, Plugin, type Editor, type MarkdownFileInfo, type TFile } from 'obsidian';
import { CancelToken } from './core/cancel';
import { countWords } from './core/chunks';
import { computeTextEdit } from './core/diff';
import { PolishCancelledError } from './core/errors';
import { hashText } from './core/hash';
import { isPolishDisabled, splitFrontmatter } from './core/pipeline';
import { polishContent, type PolishOutcome, type PolishProgress } from './core/polisher';
import { DEFAULT_SYSTEM_PROMPT } from './core/prompt';
import { splitSelectionWhitespace, wrapPolishedSelection } from './core/selection';
import {
	createEmptyState,
	createSectionCache,
	isAlreadyPolished,
	markPolished,
	parseState,
	type PolishState,
} from './core/state';
import { chatWithOllama } from './ollama';
import { DEFAULT_SETTINGS, PolishNotesSettingTab, sanitizeSettings, type PolishNotesSettings } from './settings';
import { DiffModal } from './ui/diff-modal';
import { ReportModal, type PolishReport, type PolishRunStatus } from './ui/report-modal';

const MIN_AUTO_WORDS = 12;
const AUTO_ERROR_COOLDOWN_MS = 60_000;
const STATUS_RESET_MS = 4000;

type StatusState = 'idle' | 'polishing' | 'polished' | 'error';
type PolishMode = 'auto' | 'manual' | 'force' | 'selection';

const STATUS_LABELS: Record<StatusState, string> = {
	idle: 'Polish Notes: idle',
	polishing: 'Polish Notes: polishing…',
	polished: 'Polish Notes: polished',
	error: 'Polish Notes: error (click for report)',
};

interface ActiveRun {
	mode: 'auto' | 'manual' | 'selection';
	token: CancelToken;
	notePath: string;
	startedAt: number;
}

interface RunArgs {
	mode: PolishMode;
	view: MarkdownView;
	file: TFile;
	snapshot: string;
}

function statsTooltip(outcome: PolishOutcome): string {
	const parts = [`${outcome.totalChunks} sections`, `${outcome.cachedChunks} from cache`, `${outcome.sentChunks} sent to model`];
	if (outcome.failedChunks > 0) {
		parts.push(`${outcome.failedChunks} left unchanged`);
	}
	return `Polish Notes: ${parts.join(', ')}`;
}

export default class PolishNotesPlugin extends Plugin {
	settings: PolishNotesSettings = { ...DEFAULT_SETTINGS };
	state: PolishState = createEmptyState();
	lastReport: PolishReport | null = null;

	private statusBarEl: HTMLElement | null = null;
	private statusResetTimer: number | null = null;
	private idleTimer: number | null = null;
	private activeRun: ActiveRun | null = null;
	private pendingAuto = false;
	private selfApplying = false;
	private lastApplied: { notePath: string; content: string } | null = null;
	private lastAutoErrorAt = 0;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.statusBarEl = this.addStatusBarItem();
		this.setStatus('idle');
		this.registerDomEvent(this.statusBarEl, 'click', () => {
			this.handleStatusClick();
		});

		this.addRibbonIcon('sparkles', 'Polish current note', () => {
			void this.polishActiveNote(false);
		});

		this.addCommand({
			id: 'polish-current-note',
			name: 'Polish current note (preview changes)',
			editorCallback: () => {
				void this.polishActiveNote(false);
			},
		});
		this.addCommand({
			id: 'repolish-current-note',
			name: 'Re-polish current note (ignore last polished state)',
			editorCallback: () => {
				void this.polishActiveNote(true);
			},
		});
		this.addCommand({
			id: 'polish-selection',
			name: 'Polish selection',
			editorCallback: (editor, ctx) => {
				void this.polishSelection(editor, ctx.file, false);
			},
		});
		this.addCommand({
			id: 'polish-selection-preview',
			name: 'Polish selection (preview changes)',
			editorCallback: (editor, ctx) => {
				void this.polishSelection(editor, ctx.file, true);
			},
		});
		this.addCommand({
			id: 'cancel-polish',
			name: 'Cancel current polish',
			callback: () => {
				this.cancelActiveRun();
			},
		});
		this.addCommand({
			id: 'show-last-polish-report',
			name: 'Show last polish report',
			callback: () => {
				this.showLastReport();
			},
		});

		this.addSettingTab(new PolishNotesSettingTab(this.app, this));

		this.registerEvent(
			this.app.workspace.on('editor-change', (editor: Editor, info: MarkdownView | MarkdownFileInfo) => {
				this.handleEditorChange(editor, info.file?.path);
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
		this.activeRun?.token.cancel();
		if (this.statusResetTimer !== null) {
			window.clearTimeout(this.statusResetTimer);
			this.statusResetTimer = null;
		}
	}

	async loadSettings(): Promise<void> {
		const stored = (await this.loadData()) as (Partial<PolishNotesSettings> & { state?: unknown }) | null;
		this.settings = sanitizeSettings(stored);
		this.state = parseState(stored?.state);
	}

	async saveSettings(): Promise<void> {
		await this.persist();
	}

	onSettingsChanged(): void {
		if (!this.settings.autoFormat) {
			this.cancelIdleTimer();
			this.pendingAuto = false;
		}
	}

	/** One write for both settings and incremental-polish state (data.json). */
	private async persist(): Promise<void> {
		await this.saveData({ ...this.settings, state: this.state });
	}

	private async persistSafely(): Promise<void> {
		try {
			await this.persist();
		} catch (error) {
			console.error('Polish Notes: could not save plugin data', error);
		}
	}

	private buildSignature(): string {
		return hashText(
			[this.settings.model, this.settings.temperature.toFixed(2), this.settings.systemPrompt.trim() || DEFAULT_SYSTEM_PROMPT].join('\u0000'),
		);
	}

	private handleEditorChange(editor: Editor, notePath: string | undefined): void {
		if (this.selfApplying) {
			return;
		}
		const value = editor.getValue();
		if (this.lastApplied && this.lastApplied.content === value && (notePath === undefined || this.lastApplied.notePath === notePath)) {
			return;
		}
		this.scheduleAutoTimer(notePath);
	}

	private scheduleAutoTimer(notePath?: string): void {
		this.cancelIdleTimer();
		if (!this.settings.autoFormat) {
			return;
		}
		if (this.activeRun && this.activeRun.mode !== 'auto') {
			return;
		}
		const delay = Math.max(5, this.settings.idleDelaySeconds) * 1000;
		this.idleTimer = window.setTimeout(() => {
			this.idleTimer = null;
			void this.runAutoPolish(notePath);
		}, delay);
	}

	private cancelIdleTimer(): void {
		if (this.idleTimer !== null) {
			window.clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
	}

	private async runAutoPolish(notePath?: string): Promise<void> {
		if (!this.settings.autoFormat) {
			return;
		}
		if (this.activeRun) {
			if (this.activeRun.mode === 'auto') {
				this.pendingAuto = true;
			}
			return;
		}

		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const file = view?.file;
		if (!view || !file) {
			return;
		}
		if (notePath !== undefined && file.path !== notePath) {
			return;
		}
		const editor = view.editor;
		const snapshot = editor.getValue();
		if (isPolishDisabled(snapshot)) {
			return;
		}
		if (this.lastApplied && this.lastApplied.notePath === file.path && this.lastApplied.content === snapshot) {
			return;
		}
		// Skip notes that have not been edited since their last completed polish.
		if (isAlreadyPolished(this.state, file.path, snapshot)) {
			return;
		}
		if (countWords(splitFrontmatter(snapshot).body) < MIN_AUTO_WORDS) {
			return;
		}

		await this.runPolish({ mode: 'auto', view, file, snapshot });
	}

	private async polishActiveNote(force: boolean): Promise<void> {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const file = view?.file;
		if (!view || !file) {
			new Notice('Open a Markdown note first.');
			return;
		}
		if (this.activeRun && this.activeRun.mode !== 'auto') {
			new Notice('Already polishing, hold on a moment.');
			return;
		}

		const editor = view.editor;
		const snapshot = editor.getValue();
		if (!snapshot.trim()) {
			new Notice('This note is empty.');
			return;
		}
		if (!force && isPolishDisabled(snapshot)) {
			new Notice('Polishing is turned off for this note (polish: false in frontmatter).');
			return;
		}
		if (!force && isAlreadyPolished(this.state, file.path, snapshot)) {
			new Notice('No edits since the last polish. Use the force re-polish command from the command palette to polish it again.', 8000);
			return;
		}

		this.cancelIdleTimer();
		if (this.activeRun) {
			// An automatic run is in flight: stop waiting for it and start the manual one.
			this.activeRun.token.cancel();
			this.pendingAuto = false;
		}
		await this.runPolish({ mode: force ? 'force' : 'manual', view, file, snapshot });
	}

	private showProgress(progress: PolishProgress, scope: 'note' | 'selection' = 'note'): void {
		const position = Math.min(progress.current + 1, progress.total);
		if (scope === 'selection') {
			const parts = progress.total > 1 ? ` part ${position}/${progress.total}` : '';
			this.setStatus(
				'polishing',
				`Polish Notes: polishing selection${parts}…`,
				'Click to cancel. Only the selected text will be changed.',
			);
			return;
		}
		const cached = progress.cached > 0 ? `, ${progress.cached} cached` : '';
		this.setStatus(
			'polishing',
			`Polish Notes: polishing section ${position}/${progress.total}${cached}…`,
			'Click to cancel. Unchanged sections are reused from the cache.',
		);
	}

	private async runPolish({ mode, view, file, snapshot }: RunArgs): Promise<void> {
		const auto = mode === 'auto';
		const editor = view.editor;
		const notePath = file.path;
		const run: ActiveRun = { mode: auto ? 'auto' : 'manual', token: new CancelToken(), notePath, startedAt: Date.now() };
		this.activeRun = run;
		this.cancelIdleTimer();
		this.setStatus('polishing', undefined, 'Click to cancel. Unchanged sections are reused from the cache.');

		const makeReport = (status: PolishRunStatus, message: string, extra: Partial<PolishReport> = {}): PolishReport => ({
			startedAt: run.startedAt,
			durationMs: Date.now() - run.startedAt,
			notePath,
			mode,
			status,
			totalChunks: 0,
			cachedChunks: 0,
			sentChunks: 0,
			changedChunks: 0,
			failedChunks: 0,
			failures: [],
			message,
			applied: false,
			...extra,
		});

		try {
			const outcome = await polishContent(snapshot, {
				title: file.basename,
				systemPrompt: this.settings.systemPrompt.trim() || DEFAULT_SYSTEM_PROMPT,
				signature: this.buildSignature(),
				cache: createSectionCache(this.state, notePath),
				isStale: () => run.token.isCancelled || editor.getValue() !== snapshot,
				onProgress: (progress) => {
					this.showProgress(progress);
				},
				callModel: (messages, maxOutputTokens) =>
					run.token.race(
						chatWithOllama(
							{ baseUrl: this.settings.ollamaUrl, model: this.settings.model, temperature: this.settings.temperature },
							messages,
							{ maxOutputTokens, timeoutMs: this.settings.requestTimeoutSeconds * 1000 },
						),
					),
			});

			const stats: Partial<PolishReport> = {
				totalChunks: outcome.totalChunks,
				cachedChunks: outcome.cachedChunks,
				sentChunks: outcome.sentChunks,
				changedChunks: outcome.polishedChunks,
				failedChunks: outcome.failedChunks,
				failures: outcome.failures,
			};

			if (!outcome.changed) {
				markPolished(this.state, notePath, snapshot);
				this.lastReport = makeReport('no-change', 'The note was already well formatted; nothing was changed.', stats);
				this.setStatus('idle');
				if (!auto) {
					new Notice('No changes needed, the note is already well formatted.');
				}
				return;
			}

			if (editor.getValue() !== snapshot) {
				throw new PolishCancelledError('The note changed while it was being polished, so the result was discarded.');
			}

			if (auto) {
				this.applyToEditor(editor, notePath, outcome.content);
				markPolished(this.state, notePath, outcome.content);
				this.lastAutoErrorAt = 0;
				if (outcome.failedChunks > 0) {
					const message = `${outcome.failedChunks} of ${outcome.totalChunks} sections could not be polished and were left unchanged. Click the status bar or run "Show last polish report" for details.`;
					this.lastReport = makeReport('applied', message, { ...stats, applied: true });
					this.setStatus('polished', 'Polish Notes: polished (some sections skipped)', outcome.failures.join(' '));
					new Notice(`Polish Notes: ${message}`, 12_000);
				} else {
					this.lastReport = makeReport('applied', 'Note polished automatically.', { ...stats, applied: true });
					this.setStatus('polished', undefined, statsTooltip(outcome));
				}
				return;
			}

			const warnings = outcome.failedChunks > 0 ? [`${outcome.failedChunks} of ${outcome.totalChunks} sections could not be polished and were left unchanged.`] : [];
			const report = makeReport('preview', 'Preview opened. Changes are applied only when you click Apply changes.', stats);
			this.lastReport = report;
			this.setStatus('idle');

			new DiffModal(
				this.app,
				snapshot,
				outcome.content,
				() => {
					if (editor.getValue() !== snapshot) {
						new Notice('The note changed after the preview was created, so it was not applied.', 10_000);
						return;
					}
					this.applyToEditor(editor, notePath, outcome.content);
					markPolished(this.state, notePath, outcome.content);
					void this.persistSafely();
					this.lastAutoErrorAt = 0;
					this.lastReport = {
						...report,
						status: 'applied',
						applied: true,
						message: 'Changes applied from the preview. Press Ctrl+Z to undo.',
					};
					if (outcome.failedChunks > 0) {
						this.setStatus('polished', 'Polish Notes: polished (some sections skipped)', outcome.failures.join(' '));
						new Notice(
							`Note polished, with ${outcome.failedChunks} section${outcome.failedChunks === 1 ? '' : 's'} left unchanged. Press Ctrl+Z to undo.`,
							10_000,
						);
					} else {
						this.setStatus('polished');
						new Notice('Note polished. Press Ctrl+Z to undo.');
					}
				},
				{ warnings: [...warnings, ...outcome.failures] },
			).open();
		} catch (error) {
			if (error instanceof PolishCancelledError) {
				const wasCancelled = run.token.isCancelled;
				const message = wasCancelled ? 'Polishing was cancelled.' : 'The note changed while it was being polished, so the result was discarded.';
				this.lastReport = makeReport(wasCancelled ? 'cancelled' : 'stale', message);
				this.setStatus('idle');
				if (!auto) {
					new Notice(`Polish Notes: ${message}`, 7000);
				}
				return;
			}
			const message = this.describeError(error);
			this.lastReport = makeReport('failed', message);
			this.setStatus('error', 'Polish Notes: error (click for report)', message);
			const now = Date.now();
			if (auto) {
				if (now - this.lastAutoErrorAt > AUTO_ERROR_COOLDOWN_MS) {
					this.lastAutoErrorAt = now;
					new Notice(`Polish Notes: ${message}`, 12_000);
				}
			} else {
				new Notice(`Polish Notes: ${message}`, 12_000);
			}
		} finally {
			if (this.activeRun === run) {
				this.activeRun = null;
			}
			await this.persistSafely();
			if (this.pendingAuto && !this.activeRun && this.settings.autoFormat) {
				this.pendingAuto = false;
				this.scheduleAutoTimer();
			}
		}
	}

	private async polishSelection(editor: Editor, file: TFile | null, preview: boolean): Promise<void> {
		const selection = editor.getSelection();
		if (!selection.trim()) {
			new Notice('Select the text you want to polish first.');
			return;
		}
		if (isPolishDisabled(editor.getValue())) {
			new Notice('Polishing is turned off for this note (polish: false in frontmatter).');
			return;
		}
		if (this.activeRun) {
			new Notice('Already polishing, hold on a moment.');
			return;
		}

		const parts = splitSelectionWhitespace(selection);
		const notePath = file?.path ?? '';
		const title = file?.basename ?? 'Selection';
		const from = editor.getCursor('from');
		const to = editor.getCursor('to');
		const run: ActiveRun = { mode: 'selection', token: new CancelToken(), notePath, startedAt: Date.now() };
		this.activeRun = run;
		this.cancelIdleTimer();
		this.setStatus('polishing', 'Polish Notes: polishing selection…', 'Click to cancel. Only the selected text will be changed.');

		const makeReport = (status: PolishRunStatus, message: string, extra: Partial<PolishReport> = {}): PolishReport => ({
			startedAt: run.startedAt,
			durationMs: Date.now() - run.startedAt,
			notePath,
			mode: 'selection',
			status,
			totalChunks: 0,
			cachedChunks: 0,
			sentChunks: 0,
			changedChunks: 0,
			failedChunks: 0,
			failures: [],
			message,
			applied: false,
			...extra,
		});

		try {
			const outcome = await polishContent(parts.core, {
				title,
				selection: true,
				systemPrompt: this.settings.systemPrompt.trim() || DEFAULT_SYSTEM_PROMPT,
				signature: this.buildSignature(),
				isStale: () => run.token.isCancelled || editor.getRange(from, to) !== selection,
				onProgress: (progress) => {
					this.showProgress(progress, 'selection');
				},
				callModel: (messages, maxOutputTokens) =>
					run.token.race(
						chatWithOllama(
							{ baseUrl: this.settings.ollamaUrl, model: this.settings.model, temperature: this.settings.temperature },
							messages,
							{ maxOutputTokens, timeoutMs: this.settings.requestTimeoutSeconds * 1000 },
						),
					),
			});

			const stats: Partial<PolishReport> = {
				totalChunks: outcome.totalChunks,
				cachedChunks: outcome.cachedChunks,
				sentChunks: outcome.sentChunks,
				changedChunks: outcome.polishedChunks,
				failedChunks: outcome.failedChunks,
				failures: outcome.failures,
			};

			if (!outcome.changed) {
				this.lastReport = makeReport('no-change', 'The selected text was already well formatted; nothing was changed.', stats);
				this.setStatus('idle');
				new Notice('No changes needed, the selection is already well formatted.');
				return;
			}

			if (editor.getRange(from, to) !== selection) {
				throw new PolishCancelledError('The selection changed while it was being polished, so the result was discarded.');
			}

			const replacement = wrapPolishedSelection(parts, outcome.content);
			const baseReport = makeReport(
				preview ? 'preview' : 'applied',
				preview ? 'Preview opened. Changes are applied to the selection only when you click Apply changes.' : 'Selection polished.',
				stats,
			);
			const apply = () => {
				if (editor.getRange(from, to) !== selection) {
					new Notice('The selection changed after the preview was created, so it was not applied.', 10_000);
					return;
				}
				this.selfApplying = true;
				try {
					editor.replaceRange(replacement, from, to);
				} finally {
					window.setTimeout(() => {
						this.selfApplying = false;
					}, 0);
				}
				this.lastAutoErrorAt = 0;
				const skippedParts = `${outcome.failedChunks} part${outcome.failedChunks === 1 ? '' : 's'}`;
				if (outcome.failedChunks > 0) {
					this.lastReport = {
						...baseReport,
						status: 'applied',
						applied: true,
						message: `Selection polished, with ${skippedParts} left unchanged. Press Ctrl+Z to undo.`,
					};
					this.setStatus('polished', 'Polish Notes: polished (some parts skipped)', outcome.failures.join(' '));
					new Notice(`Selection polished, with ${skippedParts} left unchanged. Press Ctrl+Z to undo.`, 10_000);
				} else {
					this.lastReport = {
						...baseReport,
						status: 'applied',
						applied: true,
						message: 'Selection polished. Press Ctrl+Z to undo.',
					};
					this.setStatus('polished');
					new Notice('Selection polished. Press Ctrl+Z to undo.');
				}
			};

			if (!preview) {
				apply();
				return;
			}

			this.lastReport = baseReport;
			this.setStatus('idle');
			const warnings =
				outcome.failedChunks > 0
					? [`${outcome.failedChunks} of ${outcome.totalChunks} parts could not be polished and were left unchanged.`]
					: [];
			new DiffModal(this.app, selection, replacement, apply, { warnings: [...warnings, ...outcome.failures] }).open();
		} catch (error) {
			if (error instanceof PolishCancelledError) {
				const wasCancelled = run.token.isCancelled;
				const message = wasCancelled
					? 'Polishing was cancelled.'
					: 'The selection changed while it was being polished, so the result was discarded.';
				this.lastReport = makeReport(wasCancelled ? 'cancelled' : 'stale', message);
				this.setStatus('idle');
				new Notice(`Polish Notes: ${message}`, 7000);
				return;
			}
			const message = this.describeError(error);
			this.lastReport = makeReport('failed', message);
			this.setStatus('error', 'Polish Notes: error (click for report)', message);
			new Notice(`Polish Notes: ${message}`, 12_000);
		} finally {
			if (this.activeRun === run) {
				this.activeRun = null;
			}
			if (this.pendingAuto && !this.activeRun && this.settings.autoFormat) {
				this.pendingAuto = false;
				this.scheduleAutoTimer();
			}
		}
	}

	private applyToEditor(editor: Editor, notePath: string, newText: string): void {
		const edit = computeTextEdit(editor.getValue(), newText);
		this.lastApplied = { notePath, content: newText };
		if (!edit) {
			return;
		}
		this.selfApplying = true;
		try {
			editor.replaceRange(edit.insert, edit.from, edit.to);
		} finally {
			window.setTimeout(() => {
				this.selfApplying = false;
			}, 0);
		}
	}

	private cancelActiveRun(): void {
		if (!this.activeRun) {
			new Notice('Nothing is being polished right now.');
			return;
		}
		this.activeRun.token.cancel();
		new Notice('Cancelling the current polish run…');
	}

	private showLastReport(): void {
		if (!this.lastReport) {
			new Notice('No polish run has been recorded yet.');
			return;
		}
		new ReportModal(this.app, this.lastReport).open();
	}

	private handleStatusClick(): void {
		if (this.activeRun) {
			this.cancelActiveRun();
			return;
		}
		this.showLastReport();
	}

	private describeError(error: unknown): string {
		if (error instanceof Error) {
			return error.message;
		}
		return String(error);
	}

	private setStatus(state: StatusState, text?: string, tooltip?: string): void {
		if (this.statusResetTimer !== null) {
			window.clearTimeout(this.statusResetTimer);
			this.statusResetTimer = null;
		}
		const label = text ?? STATUS_LABELS[state];
		if (this.statusBarEl) {
			this.statusBarEl.setText(label);
			this.statusBarEl.setAttr('aria-label', tooltip ?? label);
			this.statusBarEl.setAttr('data-polish-state', state);
		}
		if (state === 'polished') {
			this.statusResetTimer = window.setTimeout(() => {
				this.statusResetTimer = null;
				this.setStatus('idle');
			}, STATUS_RESET_MS);
		}
	}
}
